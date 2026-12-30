import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import type { ToolInvocation } from "@microsoft/copilot-sdk";
import { authorizeToolCall, createApplyTool } from "./apply-tool.ts";
import {
  AFTER_CONTENT,
  AFTER_HASH,
  BEFORE_CONTENT,
  BEFORE_HASH,
  createProposal,
  hashContent,
  type ApplyToolArgs,
  type Proposal,
} from "./contract.ts";
import { ProposalLedger } from "./ledger.ts";
import { reconcileByTargetHash } from "./reconcile.ts";
import { createDisposableWorkspace } from "./workspace.ts";

interface Fixture {
  root: string;
  workspaceRoot: string;
  targetPath: string;
  proposal: Proposal;
  ledger: ProposalLedger;
  args: ApplyToolArgs;
}

async function createFixture(options: {
  approved?: boolean;
  approver?: string;
  expiresAt?: string;
  terminalStatus?: "applied" | "compensated";
} = {}): Promise<Fixture> {
  await mkdir(".test-state", { recursive: true });
  const root = await mkdtemp(path.join(".test-state", "aro-apply-tool-"));
  const workspace = await createDisposableWorkspace(root);
  const proposal = createProposal(
    workspace.root,
    `workspace-${randomUUID()}`,
    "local-user",
    `proposal-${randomUUID()}`,
    randomUUID(),
  );
  if (options.expiresAt) proposal.expiresAt = options.expiresAt;
  const ledger = await ProposalLedger.create(
    path.join(root, "ledger"),
    proposal,
    options.terminalStatus,
  );
  await ledger.awaitApproval();
  if (options.approved !== false) {
    await ledger.decide({
      proposalId: proposal.proposalId,
      approver: options.approver ?? "local-user",
      decision: "approved",
      decidedAt: new Date().toISOString(),
    });
  }
  return {
    root,
    workspaceRoot: workspace.root,
    targetPath: workspace.targetPath,
    proposal,
    ledger,
    args: {
      proposalId: proposal.proposalId,
      workspaceId: proposal.workspaceId,
      idempotencyKey: proposal.idempotencyKey,
      canonicalRelativePath: proposal.canonicalRelativePath,
      beforeHash: proposal.beforeHash,
      afterHash: proposal.afterHash,
    },
  };
}

function invocation(): ToolInvocation {
  return {
    sessionId: `session-${randomUUID()}`,
    toolCallId: `tool-${randomUUID()}`,
    toolName: "apply_poc_file",
    arguments: undefined,
    signal: new AbortController().signal,
  };
}

test("unapproved, wrong-approver, and expired calls cannot write", async (t) => {
  await t.test("unapproved", async () => {
    const fixture = await createFixture({ approved: false });
    try {
      assert.throws(
        () =>
          authorizeToolCall(fixture.args, {
            ledger: fixture.ledger,
            authorizedApprover: "local-user",
          }),
        /not approved/,
      );
      assert.equal(hashContent(await readFile(fixture.targetPath)), BEFORE_HASH);
    } finally {
      await rm(fixture.root, { recursive: true });
    }
  });

  await t.test("wrong approver", async () => {
    const fixture = await createFixture({ approver: "another-user" });
    try {
      assert.throws(
        () =>
          authorizeToolCall(fixture.args, {
            ledger: fixture.ledger,
            authorizedApprover: "local-user",
          }),
        /wrong approver/,
      );
      assert.equal(hashContent(await readFile(fixture.targetPath)), BEFORE_HASH);
    } finally {
      await rm(fixture.root, { recursive: true });
    }
  });

  await t.test("expired", async () => {
    const fixture = await createFixture({
      expiresAt: "2020-01-01T00:00:00.000Z",
    });
    try {
      assert.throws(
        () =>
          authorizeToolCall(fixture.args, {
            ledger: fixture.ledger,
            authorizedApprover: "local-user",
          }),
        /expired/,
      );
      assert.equal(hashContent(await readFile(fixture.targetPath)), BEFORE_HASH);
    } finally {
      await rm(fixture.root, { recursive: true });
    }
  });
});

test("completed idempotency key returns without another tool attempt", async () => {
  const fixture = await createFixture();
  try {
    const tool = createApplyTool({
      ledger: fixture.ledger,
      authorizedApprover: "local-user",
    });
    assert.ok(tool.handler);
    await tool.handler(fixture.args, invocation());
    assert.equal(fixture.ledger.state.attempts, 1);
    const duplicate = await tool.handler(fixture.args, invocation());
    assert.deepEqual(duplicate, {
      status: "already-applied",
      proposalId: fixture.proposal.proposalId,
      idempotencyKey: fixture.proposal.idempotencyKey,
      beforeHash: fixture.proposal.beforeHash,
      afterHash: fixture.proposal.afterHash,
      attempt: 1,
    });
    assert.equal(fixture.ledger.state.attempts, 1);
    assert.equal(hashContent(await readFile(fixture.targetPath)), AFTER_HASH);
  } finally {
    await rm(fixture.root, { recursive: true });
  }
});

test("stale precondition never overwrites a later edit", async () => {
  const fixture = await createFixture();
  const changedContent = "export const userEdit = true;\n";
  await writeFile(fixture.targetPath, changedContent, "utf8");
  try {
    const tool = createApplyTool({
      ledger: fixture.ledger,
      authorizedApprover: "local-user",
    });
    assert.ok(tool.handler);
    await assert.rejects(
      Promise.resolve(tool.handler(fixture.args, invocation())),
      /Stale precondition/,
    );
    assert.equal(fixture.ledger.state.status, "stale");
    assert.equal(await readFile(fixture.targetPath, "utf8"), changedContent);
  } finally {
    await rm(fixture.root, { recursive: true });
  }
});

test("separately approved inverse restores exact preimage", async () => {
  const forward = await createFixture();
  try {
    const forwardTool = createApplyTool({
      ledger: forward.ledger,
      authorizedApprover: "local-user",
    });
    assert.ok(forwardTool.handler);
    await forwardTool.handler(forward.args, invocation());
    assert.equal(await readFile(forward.targetPath, "utf8"), AFTER_CONTENT);

    const inverseProposal: Proposal = {
      ...forward.proposal,
      proposalId: `proposal-${randomUUID()}`,
      idempotencyKey: randomUUID(),
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
      beforeHash: AFTER_HASH,
      beforeContent: AFTER_CONTENT,
      afterHash: BEFORE_HASH,
      afterContent: BEFORE_CONTENT,
    };
    const inverseLedger = await ProposalLedger.create(
      path.join(forward.root, "inverse-ledger"),
      inverseProposal,
      "compensated",
    );
    await inverseLedger.awaitApproval();
    await inverseLedger.decide({
      proposalId: inverseProposal.proposalId,
      approver: "local-user",
      decision: "approved",
      decidedAt: new Date().toISOString(),
    });
    const inverseTool = createApplyTool({
      ledger: inverseLedger,
      authorizedApprover: "local-user",
    });
    assert.ok(inverseTool.handler);
    await inverseTool.handler(
      {
        proposalId: inverseProposal.proposalId,
        workspaceId: inverseProposal.workspaceId,
        idempotencyKey: inverseProposal.idempotencyKey,
        canonicalRelativePath: inverseProposal.canonicalRelativePath,
        beforeHash: inverseProposal.beforeHash,
        afterHash: inverseProposal.afterHash,
      },
      invocation(),
    );
    assert.equal(inverseLedger.state.status, "compensated");
    assert.equal(await readFile(forward.targetPath, "utf8"), BEFORE_CONTENT);
  } finally {
    await rm(forward.root, { recursive: true });
  }
});

test("abort before execution leaves the target unchanged and records unknown", async () => {
  const fixture = await createFixture();
  try {
    const controller = new AbortController();
    controller.abort();
    const tool = createApplyTool({
      ledger: fixture.ledger,
      authorizedApprover: "local-user",
    });
    assert.ok(tool.handler);
    await assert.rejects(
      Promise.resolve(
        tool.handler(fixture.args, {
          ...invocation(),
          signal: controller.signal,
        }),
      ),
      /aborted/,
    );
    assert.equal(fixture.ledger.state.status, "outcome unknown");
    assert.equal(hashContent(await readFile(fixture.targetPath)), BEFORE_HASH);
  } finally {
    await rm(fixture.root, { recursive: true });
  }
});

test("tool-side failure before the write is classified as failed", async () => {
  const fixture = await createFixture();
  try {
    const tool = createApplyTool({
      ledger: fixture.ledger,
      authorizedApprover: "local-user",
      failureInjection: { mode: "fail-before-write" },
    });
    assert.ok(tool.handler);
    await assert.rejects(
      Promise.resolve(tool.handler(fixture.args, invocation())),
      /Injected tool failure/,
    );
    assert.equal(fixture.ledger.state.status, "failed");
    assert.equal(hashContent(await readFile(fixture.targetPath)), BEFORE_HASH);
  } finally {
    await rm(fixture.root, { recursive: true });
  }
});

test("post-write ambiguity reconciles the after hash without replay", async () => {
  const fixture = await createFixture();
  try {
    const tool = createApplyTool({
      ledger: fixture.ledger,
      authorizedApprover: "local-user",
      failureInjection: { mode: "fail-after-write" },
    });
    assert.ok(tool.handler);
    await assert.rejects(
      Promise.resolve(tool.handler(fixture.args, invocation())),
      /Injected disconnect ambiguity/,
    );
    assert.equal(fixture.ledger.state.status, "outcome unknown");
    assert.equal(await reconcileByTargetHash(fixture.ledger), "applied");
    assert.equal(fixture.ledger.state.status, "applied");
    assert.equal(fixture.ledger.state.attempts, 1);
    assert.equal(hashContent(await readFile(fixture.targetPath)), AFTER_HASH);
  } finally {
    await rm(fixture.root, { recursive: true });
  }
});
