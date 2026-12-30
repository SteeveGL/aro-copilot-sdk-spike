import { createHash } from "node:crypto";
import { lstat, realpath } from "node:fs/promises";
import path from "node:path";

export const CANONICAL_RELATIVE_PATH = "fixtures/copilot-marker.ts";
export const BEFORE_HASH =
  "ec526a8756c7da0c2e64546f09d87c527e510942dda9bbb873a666d785c2007b";
export const AFTER_HASH =
  "c4c61208a3ff6cdda9b3b2b969beb3f62ee52b0bd4a70b9a364ebe989a41f120";
export const BEFORE_CONTENT = `export function fixtureValue(): string {
  return "fixture-before";
}
`;
export const AFTER_CONTENT = `export function fixtureValue(): string {
  return "fixture-before";
}

export function pocMarker(): string {
  return "aro-copilot-poc-applied";
}
`;

export type OperationStatus =
  | "proposed"
  | "awaiting approval"
  | "approved"
  | "rejected"
  | "expired"
  | "applying"
  | "applied"
  | "failed"
  | "stale"
  | "outcome unknown"
  | "cancelled"
  | "reconciliation required"
  | "compensation proposed"
  | "compensated";

export interface Proposal {
  proposalId: string;
  workspaceId: string;
  workspaceRoot: string;
  canonicalRelativePath: typeof CANONICAL_RELATIVE_PATH;
  beforeHash: string;
  beforeContent: string;
  afterHash: string;
  afterContent: string;
  operationKind: "replace-file-if-unchanged";
  authorizedApprover: string;
  createdAt: string;
  expiresAt: string;
  singleUse: true;
  idempotencyKey: string;
}

export interface Approval {
  proposalId: string;
  approver: string;
  decision: "approved" | "rejected";
  decidedAt: string;
}

export interface ApplyToolArgs {
  proposalId: string;
  workspaceId: string;
  idempotencyKey: string;
  canonicalRelativePath: string;
  beforeHash: string;
  afterHash: string;
}

export function hashContent(content: string | Uint8Array): string {
  return createHash("sha256").update(content).digest("hex");
}

export async function canonicalWorkspaceRoot(workspaceRoot: string): Promise<string> {
  const canonical = await realpath(workspaceRoot);
  const stat = await lstat(canonical);
  if (!stat.isDirectory()) {
    throw new Error(`Workspace root is not a directory: ${workspaceRoot}`);
  }
  return canonical;
}

export async function canonicalTargetPath(
  workspaceRoot: string,
  relativePath = CANONICAL_RELATIVE_PATH,
): Promise<string> {
  const root = await canonicalWorkspaceRoot(workspaceRoot);
  if (relativePath !== CANONICAL_RELATIVE_PATH) {
    throw new Error(`Non-canonical target path: ${relativePath}`);
  }
  const target = path.resolve(root, relativePath);
  if (!target.startsWith(`${root}${path.sep}`)) {
    throw new Error(`Target resolves outside workspace: ${relativePath}`);
  }
  return target;
}

export function createProposal(
  workspaceRoot: string,
  workspaceId: string,
  authorizedApprover: string,
  proposalId: string,
  idempotencyKey: string,
  createdAt = new Date(),
): Proposal {
  const expiresAt = new Date(createdAt.getTime() + 10 * 60 * 1000);
  return {
    proposalId,
    workspaceId,
    workspaceRoot,
    canonicalRelativePath: CANONICAL_RELATIVE_PATH,
    beforeHash: BEFORE_HASH,
    beforeContent: BEFORE_CONTENT,
    afterHash: AFTER_HASH,
    afterContent: AFTER_CONTENT,
    operationKind: "replace-file-if-unchanged",
    authorizedApprover,
    createdAt: createdAt.toISOString(),
    expiresAt: expiresAt.toISOString(),
    singleUse: true,
    idempotencyKey,
  };
}

export function assertToolArgsMatchProposal(
  args: ApplyToolArgs,
  proposal: Proposal,
): void {
  const expected: ApplyToolArgs = {
    proposalId: proposal.proposalId,
    workspaceId: proposal.workspaceId,
    idempotencyKey: proposal.idempotencyKey,
    canonicalRelativePath: proposal.canonicalRelativePath,
    beforeHash: proposal.beforeHash,
    afterHash: proposal.afterHash,
  };
  if (JSON.stringify(args) !== JSON.stringify(expected)) {
    throw new Error("Tool arguments do not exactly match the immutable proposal");
  }
}
