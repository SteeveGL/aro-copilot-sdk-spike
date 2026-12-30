import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { CopilotClient, type SessionEvent } from "@microsoft/copilot-sdk";
import { authorizeToolCall, createApplyTool, TOOL_NAME } from "./apply-tool.ts";
import {
  AFTER_HASH,
  createProposal,
  hashContent,
  type ApplyToolArgs,
} from "./contract.ts";
import { ProposalLedger } from "./ledger.ts";
import { createDisposableWorkspace } from "./workspace.ts";

const root = path.resolve("spike-state", randomUUID());
await mkdir(root, { recursive: true });
const { root: workspaceRoot } = await createDisposableWorkspace(root);
const workspaceId = `workspace-${randomUUID()}`;

const client = new CopilotClient({ mode: "coding-agent" });
try {
  const auth = await client.getAuthStatus();
  if (!auth.isAuthenticated || !auth.login) {
    throw new Error("A signed-in Copilot account is required for this spike");
  }
  const approver = auth.login;
  const proposal = createProposal(
    workspaceRoot,
    workspaceId,
    approver,
    `proposal-${randomUUID()}`,
    randomUUID(),
  );
  const ledger = await ProposalLedger.create(path.join(root, "ledger"), proposal);
  await ledger.awaitApproval();
  await ledger.decide({
    proposalId: proposal.proposalId,
    approver,
    decision: "approved",
    decidedAt: new Date().toISOString(),
  });

  const events: SessionEvent[] = [];
  const tool = createApplyTool({ ledger, authorizedApprover: auth.login });
  const sessionId = `aro-poc-${randomUUID()}`;
  const session = await client.createSession({
    sessionId,
    model: "claude-sonnet-5.5",
    workingDirectory: proposal.workspaceRoot,
    filesystem: {
      trackFileChanges: false,
    },
    execution: {
      maxToolTurns: 3,
    },
    tools: {
      definitions: [tool],
      availableTools: [`custom:${TOOL_NAME}`],
    },
    permissions: {
      onRequest: async () => ({
        kind: "reject",
        feedback: "No general permissions are granted",
      }),
    },
    hooks: {
      enableHostHooks: false,
      enableRepositoryHooks: false,
      handlers: {
        onPreToolUse: async (input, invocation) => {
          if (input.toolName !== TOOL_NAME) {
            return {
              permissionDecision: "deny",
              permissionDecisionReason: `Unexpected tool: ${input.toolName}`,
            };
          }
          try {
            authorizeToolCall(input.toolArgs as ApplyToolArgs, {
              ledger,
              authorizedApprover: approver,
            });
            await ledger.record("tool-approved-by-hook", ledger.state.status, {
              sessionId: invocation.sessionId,
              toolCallId: input.toolCallId ?? null,
              toolName: input.toolName,
              scope: input.toolArgs,
            });
            return { permissionDecision: "allow" };
          } catch (error) {
            return {
              permissionDecision: "deny",
              permissionDecisionReason:
                error instanceof Error ? error.message : String(error),
            };
          }
        },
      },
    },
    events: {
      streaming: true,
      onEvent: (event) => {
        events.push(event);
      },
    },
  });

  const args: ApplyToolArgs = {
    proposalId: proposal.proposalId,
    workspaceId: proposal.workspaceId,
    idempotencyKey: proposal.idempotencyKey,
    canonicalRelativePath: proposal.canonicalRelativePath,
    beforeHash: proposal.beforeHash,
    afterHash: proposal.afterHash,
  };
  const response = await session.sendAndWait({
    prompt: [
      "You are the Aro Implementer for one exact operation.",
      `Call ${TOOL_NAME} exactly once with these exact JSON arguments:`,
      JSON.stringify(args),
      "Do not inspect, explain, edit, or use any other tool.",
      "After the tool succeeds, reply only with: APPLIED",
    ].join("\n"),
  });
  await session.disconnect();

  const state = ledger.state;
  const targetPath = path.join(workspaceRoot, proposal.canonicalRelativePath);
  const observedHash = hashContent(await readFile(targetPath));
  if (state.status !== "applied" || observedHash !== AFTER_HASH) {
    throw new Error(`Expected applied ${AFTER_HASH}, observed ${state.status} ${observedHash}`);
  }
  await writeFile(
    path.join(root, "sdk-events.jsonl"),
    `${events.map((event) => JSON.stringify(event)).join("\n")}\n`,
    "utf8",
  );
  const evidence = {
    evidenceDirectory: root,
    runtimePackage: "@microsoft/copilot-sdk@2.0.16",
    account: approver,
    sessionId,
    proposalId: proposal.proposalId,
    status: state.status,
    attempts: state.attempts,
    observedHash,
    assistantReply: response?.data.content ?? null,
    eventTypes: [...new Set(events.map((event) => event.type))],
    toolEvents: events
      .filter(
        (event) => event.type.startsWith("tool.") || event.type === "permission.requested",
      )
      .map((event) => ({ type: event.type, id: event.id })),
  };
  await writeFile(
    path.join(root, "evidence.json"),
    `${JSON.stringify(evidence, null, 2)}\n`,
    "utf8",
  );
  console.log(JSON.stringify(evidence, null, 2));
} finally {
  const errors = await client.stop();
  if (errors.length > 0) {
    throw new AggregateError(errors, "Copilot client shutdown failed");
  }
}
