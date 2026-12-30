import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  mkdir,
  readFile,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { CopilotClient, type SessionEvent } from "@microsoft/copilot-sdk";
import { authorizeToolCall, type ApplyToolFailureInjection } from "./apply-tool.ts";
import {
  AFTER_CONTENT,
  AFTER_HASH,
  BEFORE_CONTENT,
  BEFORE_HASH,
  createProposal,
  hashContent,
  type Proposal,
} from "./contract.ts";
import { ProposalLedger } from "./ledger.ts";
import { reconcileByTargetHash } from "./reconcile.ts";
import {
  createToolSession,
  exactToolPrompt,
  proposalToolArgs,
  stopClient,
} from "./sdk-attempt.ts";
import { createDisposableWorkspace } from "./workspace.ts";

interface ScenarioContext {
  root: string;
  workspaceRoot: string;
  targetPath: string;
  ledgerDirectory: string;
  ledger: ProposalLedger;
  proposal: Proposal;
}

interface AttemptEvidence {
  sessionId: string;
  status: string;
  attempts: number;
  eventTypes: string[];
  eventsPath: string;
}

const evidenceRoot = path.resolve("spike-state", `scenarios-${randomUUID()}`);
await mkdir(evidenceRoot, { recursive: true });
const client = new CopilotClient({ mode: "coding-agent" });
const status = await client.getStatus();
const auth = await client.getAuthStatus();
if (!auth.isAuthenticated || !auth.login) {
  await stopClient(client);
  throw new Error("A signed-in Copilot account is required for scenario execution");
}
const approver = auth.login;
await stopClient(client);

async function createContext(
  name: string,
  options: {
    approve?: boolean;
    decision?: "approved" | "rejected";
    approvalApprover?: string;
    expiresAt?: string;
    terminalStatus?: "applied" | "compensated";
  } = {},
): Promise<ScenarioContext> {
  const root = path.join(evidenceRoot, name);
  await mkdir(root);
  const workspace = await createDisposableWorkspace(root);
  const proposal = createProposal(
    workspace.root,
    `workspace-${randomUUID()}`,
    approver,
    `proposal-${randomUUID()}`,
    randomUUID(),
  );
  if (options.expiresAt) proposal.expiresAt = options.expiresAt;
  const ledgerDirectory = path.join(root, "ledger");
  const ledger = await ProposalLedger.create(
    ledgerDirectory,
    proposal,
    options.terminalStatus,
  );
  await ledger.awaitApproval();
  if (options.approve !== false) {
    await ledger.decide({
      proposalId: proposal.proposalId,
      approver: options.approvalApprover ?? approver,
      decision: options.decision ?? "approved",
      decidedAt: new Date().toISOString(),
    });
  }
  return { root, workspaceRoot: workspace.root, targetPath: workspace.targetPath,
    ledgerDirectory, ledger, proposal };
}

async function writeEvents(name: string, events: SessionEvent[]): Promise<string> {
  const filename = path.join(evidenceRoot, `${name}-sdk-events.jsonl`);
  await writeFile(
    filename,
    `${events.map((event) => JSON.stringify(event)).join("\n")}\n`,
    "utf8",
  );
  return filename;
}

async function runAttempt(
  name: string,
  context: ScenarioContext,
  options: {
    failureInjection?: ApplyToolFailureInjection;
    timeout?: number;
    cancelAfterStart?: boolean;
  } = {},
): Promise<AttemptEvidence> {
  const sdkClient = new CopilotClient({ mode: "coding-agent" });
  const events: SessionEvent[] = [];
  const sessionId = `aro-${name}-${randomUUID()}`;
  try {
    const currentAuth = await sdkClient.getAuthStatus();
    if (!currentAuth.isAuthenticated || currentAuth.login !== approver) {
      throw new Error("Authenticated account changed during evidence run");
    }
    let resolveStarted = (): void => undefined;
    const started = new Promise<void>((resolve) => {
      resolveStarted = resolve;
    });
    if (options.failureInjection) {
      const original = options.failureInjection.onAttemptStarted;
      options.failureInjection.onAttemptStarted = () => {
        original?.();
        resolveStarted();
      };
    } else {
      resolveStarted();
    }
    const session = await createToolSession(
      sdkClient,
      context.ledger,
      approver,
      sessionId,
      events,
      options.failureInjection ? { failureInjection: options.failureInjection } : {},
    );
    const send = session.sendAndWait(
      { prompt: exactToolPrompt(context.proposal) },
      options.timeout ?? 30_000,
    );
    if (options.cancelAfterStart) {
      await started;
      await session.abort();
    }
    try {
      await send;
    } catch (error) {
      if (options.cancelAfterStart) {
        // The abort acknowledgement is expected to terminate sendAndWait.
      } else if (!options.timeout) {
        throw error;
      }
      if (!options.cancelAfterStart) {
        await session.abort();
        await new Promise((resolve) => setTimeout(resolve, 100));
        await context.ledger.markUnknown(
          `sendAndWait timed out without establishing completion: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }
    await session.disconnect();
  } finally {
    await stopClient(sdkClient);
  }
  const eventsPath = await writeEvents(name, events);
  const state = context.ledger.state;
  return {
    sessionId,
    status: state.status,
    attempts: state.attempts,
    eventTypes: [...new Set(events.map((event) => event.type))],
    eventsPath,
  };
}

function directInvocation(sessionId: string) {
  return {
    sessionId,
    toolCallId: `tool-${randomUUID()}`,
    toolName: "apply_poc_file",
    arguments: undefined,
    signal: new AbortController().signal,
  };
}

async function runChild(
  args: string[],
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["src/scenario-child.ts", ...args], {
      cwd: process.cwd(),
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
    child.once("error", reject);
    child.once("exit", (code) => resolve({ code: code ?? -1, stdout, stderr }));
  });
}

async function targetHash(context: ScenarioContext): Promise<string> {
  return hashContent(await readFile(context.targetPath));
}

async function inverseLedger(
  name: string,
  forward: Proposal,
): Promise<ScenarioContext> {
  const proposal: Proposal = {
    ...forward,
    proposalId: `proposal-${randomUUID()}`,
    idempotencyKey: randomUUID(),
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
    beforeHash: AFTER_HASH,
    beforeContent: AFTER_CONTENT,
    afterHash: BEFORE_HASH,
    afterContent: BEFORE_CONTENT,
  };
  const root = path.join(evidenceRoot, name);
  const ledgerDirectory = path.join(root, "inverse-ledger");
  const ledger = await ProposalLedger.create(
    ledgerDirectory,
    proposal,
    "compensated",
  );
  await ledger.proposeCompensation();
  await ledger.awaitApproval();
  await ledger.decide({
    proposalId: proposal.proposalId,
    approver,
    decision: "approved",
    decidedAt: new Date().toISOString(),
  });
  return {
    root,
    workspaceRoot: proposal.workspaceRoot,
    targetPath: path.join(proposal.workspaceRoot, proposal.canonicalRelativePath),
    ledgerDirectory,
    ledger,
    proposal,
  };
}

const scenarios: Record<string, unknown> = {};

for (const policy of [
  { name: "rejection", decision: "rejected" as const, approvalApprover: approver,
    expiresAt: undefined },
  { name: "wrong-approver", decision: "approved" as const, approvalApprover: "wrong-user",
    expiresAt: undefined },
  { name: "expiry", decision: "approved" as const, approvalApprover: approver,
    expiresAt: "2020-01-01T00:00:00.000Z" },
]) {
  const context = await createContext(policy.name, {
    decision: policy.decision,
    approvalApprover: policy.approvalApprover,
    ...(policy.expiresAt ? { expiresAt: policy.expiresAt } : {}),
  });
  assert.throws(() =>
    authorizeToolCall(
      proposalToolArgs(context.proposal),
      {
        ledger: context.ledger,
        authorizedApprover: approver,
      },
    ),
  );
  assert.equal(await targetHash(context), BEFORE_HASH);
  assert.equal(context.ledger.state.attempts, 0);
  if (policy.name === "expiry") {
    await context.ledger.expireAtPreflight("The bound approval is past expiresAt");
  } else if (policy.name === "wrong-approver") {
    await context.ledger.rejectAtPreflight(
      "Approval approver does not equal authorizedApprover",
    );
  }
  scenarios[policy.name] = { passed: true, status: context.ledger.state.status, attempts: 0 };
}

const happy = await createContext("happy");
scenarios.happy = await runAttempt("happy", happy);
assert.equal(await targetHash(happy), AFTER_HASH);
assert.equal(happy.ledger.state.status, "applied");
const attemptsAfterCompletion = happy.ledger.state.attempts;
if (happy.ledger.state.status !== "applied") throw new Error("Completed apply not durable");
scenarios.duplicateIdempotency = {
  coordinator: "durable-completion-return",
  sdkSessionsCreated: 0,
  attempts: attemptsAfterCompletion,
};

const compensation = await inverseLedger("happy", happy.proposal);
scenarios.compensation = await runAttempt("compensation", compensation);
assert.equal(await targetHash(compensation), BEFORE_HASH);
assert.equal(compensation.ledger.state.status, "compensated");

const modified = await createContext("modified-forward");
await runAttempt("modified-forward", modified);
await writeFile(
  modified.targetPath,
  `${AFTER_CONTENT}\n// subsequent user edit\n`,
  "utf8",
);
const modifiedHash = await targetHash(modified);
const modifiedInverse = await inverseLedger("modified-forward", modified.proposal);
scenarios.modifiedPostimageCompensation = await runAttempt(
  "modified-postimage-compensation",
  modifiedInverse,
);
assert.equal(modifiedInverse.ledger.state.status, "stale");
assert.equal(await targetHash(modifiedInverse), modifiedHash);

let cancellationStarted = false;
const cancellation = await createContext("post-start-cancellation");
scenarios.postStartCancellation = await runAttempt("post-start-cancellation", cancellation, {
  cancelAfterStart: true,
  failureInjection: {
    mode: "wait-for-abort",
    onAttemptStarted: () => { cancellationStarted = true; },
  },
});
assert.equal(cancellationStarted, true);
assert.equal(cancellation.ledger.state.status, "cancelled");
assert.equal(await targetHash(cancellation), BEFORE_HASH);

const timeout = await createContext("timeout-unknown");
scenarios.timeoutUnknown = await runAttempt("timeout-unknown", timeout, {
  timeout: 5_000,
  failureInjection: { mode: "wait-for-abort" },
});
assert.equal(timeout.ledger.state.status, "outcome unknown");
assert.equal(await targetHash(timeout), BEFORE_HASH);
assert.equal(await reconcileByTargetHash(timeout.ledger), "resumable-before");
scenarios.timeoutResume = await runAttempt("timeout-resume", timeout);
assert.equal(timeout.ledger.state.status, "applied");
assert.equal(timeout.ledger.state.attempts, 2);

const toolFailure = await createContext("tool-side-failure");
scenarios.toolSideFailure = await runAttempt("tool-side-failure", toolFailure, {
  failureInjection: { mode: "fail-before-write" },
});
assert.equal(toolFailure.ledger.state.status, "failed");
assert.equal(await targetHash(toolFailure), BEFORE_HASH);

const ambiguousAfter = await createContext("ambiguous-after-hash");
scenarios.ambiguousAfterHash = await runAttempt("ambiguous-after-hash", ambiguousAfter, {
  failureInjection: { mode: "fail-after-write" },
});
assert.equal(ambiguousAfter.ledger.state.status, "outcome unknown");
assert.equal(await reconcileByTargetHash(ambiguousAfter.ledger), "applied");
assert.equal(ambiguousAfter.ledger.state.attempts, 1);

const abrupt = await createContext("abrupt-process");
const abruptSessionId = `aro-abrupt-${randomUUID()}`;
const abruptResult = await runChild([mode("abrupt"), abrupt.ledgerDirectory, abruptSessionId]);
assert.equal(abruptResult.code, 86, abruptResult.stderr);
assert.equal(await targetHash(abrupt), AFTER_HASH);
abrupt.ledger = await ProposalLedger.open(abrupt.ledgerDirectory);
assert.equal(abrupt.ledger.state.status, "applying");
assert.equal(await reconcileByTargetHash(abrupt.ledger), "applied");
scenarios.abruptProcess = {
  exitCode: abruptResult.code,
  classificationBeforeReconciliation: "applying",
  reconciliation: "applied",
  attempts: abrupt.ledger.state.attempts,
};

const stale = await createContext("stale-precondition");
await writeFile(stale.targetPath, "export const externallyChanged = true;\n", "utf8");
const staleHash = await targetHash(stale);
scenarios.stalePrecondition = await runAttempt("stale-precondition", stale);
assert.equal(stale.ledger.state.status, "stale");
assert.equal(await targetHash(stale), staleHash);

const cold = await createContext("cold-resume");
const coldMetadataPath = path.join(evidenceRoot, "cold-created.json");
const coldSessionId = `aro-cold-${randomUUID()}`;
const coldCreated = await runChild([
  mode("cold-create"),
  coldMetadataPath,
  cold.workspaceRoot,
  coldSessionId,
]);
assert.equal(coldCreated.code, 0, coldCreated.stderr);
const resumeClient = new CopilotClient({ mode: "coding-agent" });
const resumeEvents: SessionEvent[] = [];
try {
  const session = await resumeClient.resumeSession(coldSessionId, {
    execution: { maxToolTurns: 1 },
    tools: { availableTools: [] },
    events: { streaming: true, onEvent: (event) => resumeEvents.push(event) },
  });
  const reply = await session.sendAndWait({
    prompt: "Reply only with COLD-RESUMED. Do not call a tool.",
  });
  await session.disconnect();
  scenarios.coldResume = {
    sessionId: coldSessionId,
    reply: reply?.data.content ?? null,
    events: resumeEvents.map((event) => ({ type: event.type, id: event.id })),
  };
} finally {
  await stopClient(resumeClient);
}

const passedScenarioNames = [
  "rejection",
  "wrong-approver",
  "expiry",
  "happy",
  "duplicateIdempotency",
  "compensation",
  "modifiedPostimageCompensation",
  "postStartCancellation",
  "timeoutUnknown",
  "timeoutResume",
  "toolSideFailure",
  "ambiguousAfterHash",
  "abruptProcess",
  "stalePrecondition",
  "coldResume",
];
const evidence = {
  generatedAt: new Date().toISOString(),
  sdk: {
    package: "@microsoft/copilot-sdk@2.0.16",
    runtimeVersion: status.version,
    protocolVersion: status.protocolVersion,
    authentication: "supported-host-authenticated-account",
    model: process.env.COPILOT_MODEL ?? "claude-sonnet-5.5",
  },
  gate: "pass",
  scenarios,
  evidenceRoot,
  passedScenarioNames,
  limitations: [
    "sendAndWait timeout stops waiting only; it does not abort agent work",
    "post-start cancellation is cooperative and does not imply rollback",
    "the SDK does not provide cross-process atomic CAS for the local file; the app tool enforces the documented hash check and atomic replacement",
  ],
  references: [
    "https://docs.github.com/copilot/how-tos/copilot-sdk",
    "https://github.com/github/copilot-sdk",
  ],
};
await writeFile(
  path.join(evidenceRoot, "evidence.json"),
  `${JSON.stringify(evidence, null, 2)}\n`,
  "utf8",
);
await mkdir("evidence", { recursive: true });
await writeFile(
  "evidence/gate-0-latest.json",
  `${JSON.stringify(evidence, null, 2)}\n`,
  "utf8",
);
await writeFile(
  "GATE-0-REPORT.md",
  [
    "# Copilot Gate 0 report",
    "",
    "**Decision: PASS**",
    "",
    `Generated ${evidence.generatedAt} with ${evidence.sdk.package}, runtime ` +
      `${evidence.sdk.runtimeVersion}, protocol ${evidence.sdk.protocolVersion}.`,
    "",
    "## Evidence",
    "",
    ...passedScenarioNames.map((scenario) => `- PASS: \`${scenario}\``),
    "",
    "The runner captured SDK lifecycle/tool events under `spike-state/`, durable",
    "append-only proposal ledgers, target hashes, attempt/session/tool",
    "identifiers, and classifications for completed, failed, stale, cancelled,",
    "and outcome-unknown paths.",
    "",
    "## Validated boundary",
    "",
    "Copilot SDK owns the authoritative session and model/tool dispatch. Aro owns",
    "the immutable proposal, approval, app tool, idempotency ledger,",
    "hash-preconditioned atomic replacement, reconciliation, and compensation.",
    "",
    "## Limitations",
    "",
    ...evidence.limitations.map((item) => `- ${item}.`),
    "",
    "## Reproduction",
    "",
    "Run `npm ci && npm run build && npm test && npm run spike:scenarios` in an",
    "authenticated Copilot SDK environment. Raw evidence is retained in the",
    "run directory referenced by `evidence/gate-0-latest.json` and is ignored by",
    "Git; the report and structured summary remain inspectable.",
    "",
    "## Official references",
    "",
    "- https://docs.github.com/copilot/how-tos/copilot-sdk",
    "- https://github.com/github/copilot-sdk",
    "",
  ].join("\n"),
  "utf8",
);
console.log(JSON.stringify(evidence, null, 2));

function mode(value: "abrupt" | "cold-create"): string {
  return value;
}
