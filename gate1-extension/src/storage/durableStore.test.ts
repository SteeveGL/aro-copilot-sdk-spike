import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, unlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createProposal } from "../domain/flow.ts";
import {
  BEFORE_CONTENT,
  DEFAULT_ROSTER,
  FLOW_ID,
  type RequestState,
} from "../domain/model.ts";
import { DurableStore } from "./durableStore.ts";

async function createStore() {
  const root = await mkdtemp(path.join(os.tmpdir(), "aro-store-"));
  const store = new DurableStore(root);
  await store.initialize();
  return { root, store };
}

test("stores roster and creates a real disposable proposal fixture", async () => {
  const { root, store } = await createStore();
  try {
    const roster = structuredClone(DEFAULT_ROSTER);
    roster.authorizedApprover = "local-user";
    await store.saveRoster(roster);
    assert.equal((await store.loadRoster()).authorizedApprover, "local-user");
    const workspace = await store.createWorkspace("workspace-one");
    assert.equal(await readFile(workspace.targetPath, "utf8"), BEFORE_CONTENT);
  } finally {
    await rm(root, { recursive: true });
  }
});

test("persists ordered audit and restores request after store restart", async () => {
  const { root, store } = await createStore();
  try {
    const workspace = await store.createWorkspace("workspace-one");
    const proposal = createProposal({
      requestId: "request-one",
      workspaceId: "workspace-one",
      workspaceRoot: workspace.root,
      authorizedApprover: "local-user",
    });
    const request: RequestState = {
      schemaVersion: 1,
      requestId: proposal.requestId,
      flowId: FLOW_ID,
      state: "awaiting approval",
      rosterMember: "Implementer",
      routingReason: "Only eligible member",
      proposal,
    };
    await store.createRequest(request, [
      {
        schemaVersion: 1,
        timestamp: new Date().toISOString(),
        requestId: request.requestId,
        proposalId: proposal.proposalId,
        idempotencyKey: proposal.idempotencyKey,
        rosterMember: "Implementer",
        state: "drafted",
        kind: "drafted",
        targetHash: proposal.beforeHash,
        details: {},
      },
      {
        schemaVersion: 1,
        timestamp: new Date().toISOString(),
        requestId: request.requestId,
        proposalId: proposal.proposalId,
        idempotencyKey: proposal.idempotencyKey,
        rosterMember: "Implementer",
        state: "proposed",
        kind: "proposed",
        targetHash: proposal.beforeHash,
        details: {},
      },
      {
        schemaVersion: 1,
        timestamp: new Date().toISOString(),
        requestId: request.requestId,
        proposalId: proposal.proposalId,
        idempotencyKey: proposal.idempotencyKey,
        rosterMember: "Implementer",
        state: "awaiting approval",
        kind: "awaiting",
        targetHash: proposal.beforeHash,
        details: {},
      },
    ]);
    const reopened = new DurableStore(root);
    const stored = await reopened.loadRequest(request.requestId);
    assert.deepEqual(
      stored.events.map((event) => event.sequence),
      [1, 2, 3],
    );
    assert.equal(stored.request.state, "awaiting approval");
  } finally {
    await rm(root, { recursive: true });
  }
});

test("does not continue from corrupted audit sequence", async () => {
  const { root, store } = await createStore();
  try {
    const workspace = await store.createWorkspace("workspace-one");
    const proposal = createProposal({
      requestId: "request-one",
      workspaceId: "workspace-one",
      workspaceRoot: workspace.root,
      authorizedApprover: "local-user",
    });
    const request: RequestState = {
      schemaVersion: 1,
      requestId: proposal.requestId,
      flowId: FLOW_ID,
      state: "awaiting approval",
      rosterMember: "Implementer",
      routingReason: "Only eligible member",
      proposal,
    };
    await store.createRequest(request, [
      {
        schemaVersion: 1,
        timestamp: new Date().toISOString(),
        requestId: request.requestId,
        proposalId: proposal.proposalId,
        idempotencyKey: proposal.idempotencyKey,
        rosterMember: "Implementer",
        state: "drafted",
        kind: "drafted",
        targetHash: proposal.beforeHash,
        details: {},
      },
    ]);
    const auditPath = path.join(root, "requests", request.requestId, "audit.jsonl");
    const audit = JSON.parse((await readFile(auditPath, "utf8")).trim()) as {
      sequence: number;
    };
    audit.sequence = 2;
    await writeFile(auditPath, `${JSON.stringify(audit)}\n`, "utf8");
    await assert.rejects(store.loadRequest(request.requestId), /corrupt/);
  } finally {
    await rm(root, { recursive: true });
  }
});

test("cancellation survives a missing target and incomplete records are hidden", async () => {
  const { root, store } = await createStore();
  try {
    const workspace = await store.createWorkspace("workspace-one");
    const proposal = createProposal({
      requestId: "request-one",
      workspaceId: "workspace-one",
      workspaceRoot: workspace.root,
      authorizedApprover: "local-user",
    });
    const request: RequestState = {
      schemaVersion: 1,
      requestId: proposal.requestId,
      flowId: FLOW_ID,
      state: "awaiting approval",
      rosterMember: "Implementer",
      routingReason: "Only eligible member",
      proposal,
    };
    await store.createRequest(request, [
      {
        schemaVersion: 1,
        timestamp: new Date().toISOString(),
        requestId: request.requestId,
        proposalId: proposal.proposalId,
        idempotencyKey: proposal.idempotencyKey,
        rosterMember: "Implementer",
        state: "awaiting approval",
        kind: "awaiting",
        targetHash: proposal.beforeHash,
        details: {},
      },
    ]);
    await unlink(workspace.targetPath);
    await store.cancelRequest(request.requestId);
    const cancelled = await store.loadRequest(request.requestId);
    assert.equal(cancelled.request.state, "cancelled");
    assert.equal(cancelled.events.at(-1)?.targetHash, null);
    assert.match(
      String(cancelled.events.at(-1)?.details.targetObservation),
      /ENOENT/,
    );

    await mkdir(path.join(root, "requests", ".pending-interrupted"));
    assert.deepEqual(
      (await store.listRequests()).map((stored) => stored.request.requestId),
      [request.requestId],
    );
  } finally {
    await rm(root, { recursive: true });
  }
});
