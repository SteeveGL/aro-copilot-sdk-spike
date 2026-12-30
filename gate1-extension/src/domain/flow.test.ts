import assert from "node:assert/strict";
import test from "node:test";
import {
  AFTER_CONTENT,
  AFTER_HASH,
  BEFORE_CONTENT,
  BEFORE_HASH,
  DEFAULT_ROSTER,
} from "./model.ts";
import { createProposal, sha256, validateRoster } from "./flow.ts";

test("POC images match committed hashes", () => {
  assert.equal(sha256(BEFORE_CONTENT), BEFORE_HASH);
  assert.equal(sha256(AFTER_CONTENT), AFTER_HASH);
});

test("proposal binds exact scope and ten-minute expiry", () => {
  const now = new Date("2026-01-01T00:00:00.000Z");
  const proposal = createProposal({
    requestId: "request-one",
    workspaceId: "workspace-one",
    workspaceRoot: "/tmp/aro/workspace",
    authorizedApprover: "local-user",
    now,
  });
  assert.equal(proposal.createdAt, now.toISOString());
  assert.equal(proposal.expiresAt, "2026-01-01T00:10:00.000Z");
  assert.equal(proposal.beforeContent, BEFORE_CONTENT);
  assert.equal(proposal.afterContent, AFTER_CONTENT);
  assert.equal(proposal.operationKind, "replace-file-if-unchanged");
  assert.equal(proposal.singleUse, true);
  assert.ok(proposal.proposalId);
  assert.ok(proposal.idempotencyKey);
});

test("roster requires only active primary Implementer and an approver", () => {
  assert.throws(() => validateRoster(DEFAULT_ROSTER), /approver/);
  const valid = structuredClone(DEFAULT_ROSTER);
  valid.authorizedApprover = "local-user";
  assert.doesNotThrow(() => validateRoster(valid));
  valid.members[1] = { ...valid.members[1]!, active: true };
  assert.throws(() => validateRoster(valid), /only active primary Implementer/);
});
