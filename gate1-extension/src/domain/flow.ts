import { createHash, randomUUID } from "node:crypto";
import {
  AFTER_CONTENT,
  AFTER_HASH,
  BEFORE_CONTENT,
  BEFORE_HASH,
  CANONICAL_RELATIVE_PATH,
  FLOW_ID,
  type Proposal,
  type Roster,
} from "./model.ts";

export function sha256(content: string | Uint8Array): string {
  return createHash("sha256").update(content).digest("hex");
}

export function validateRoster(roster: Roster): void {
  if (roster.schemaVersion !== 1 || !roster.name.trim()) {
    throw new Error("Roster name and schema version are required");
  }
  if (!roster.authorizedApprover.trim()) {
    throw new Error("Authorized approver is required");
  }
  const implementer = roster.members.find((member) => member.name === "Implementer");
  const reviewer = roster.members.find((member) => member.name === "Reviewer");
  const activeMembers = roster.members.filter((member) => member.active);
  if (
    activeMembers.length !== 1 ||
    implementer?.active !== true ||
    implementer.primary !== true ||
    reviewer?.active !== false ||
    reviewer.primary !== false
  ) {
    throw new Error("The POC roster must contain only active primary Implementer");
  }
}

export function createProposal(input: {
  requestId: string;
  workspaceId: string;
  workspaceRoot: string;
  authorizedApprover: string;
  now?: Date;
}): Proposal {
  const now = input.now ?? new Date();
  const proposal: Proposal = {
    proposalId: `proposal-${randomUUID()}`,
    requestId: input.requestId,
    workspaceId: input.workspaceId,
    workspaceRoot: input.workspaceRoot,
    canonicalRelativePath: CANONICAL_RELATIVE_PATH,
    beforeHash: BEFORE_HASH,
    beforeContent: BEFORE_CONTENT,
    afterHash: AFTER_HASH,
    afterContent: AFTER_CONTENT,
    operationKind: "replace-file-if-unchanged",
    authorizedApprover: input.authorizedApprover,
    createdAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + 10 * 60 * 1000).toISOString(),
    singleUse: true,
    idempotencyKey: randomUUID(),
  };
  validateProposal(proposal);
  return proposal;
}

export function validateProposal(proposal: Proposal): void {
  if (proposal.canonicalRelativePath !== CANONICAL_RELATIVE_PATH) {
    throw new Error("Proposal path is not canonical");
  }
  if (proposal.operationKind !== "replace-file-if-unchanged" || proposal.singleUse !== true) {
    throw new Error("Proposal operation and approval semantics are invalid");
  }
  if (
    sha256(proposal.beforeContent) !== BEFORE_HASH ||
    sha256(proposal.afterContent) !== AFTER_HASH
  ) {
    throw new Error("Proposal content hashes do not match the POC contract");
  }
  if (Date.parse(proposal.expiresAt) <= Date.parse(proposal.createdAt)) {
    throw new Error("Proposal expiry must follow creation");
  }
}

export const POC_FLOW = {
  id: FLOW_ID,
  label: "Apply POC marker",
  target: CANONICAL_RELATIVE_PATH,
  beforeHash: BEFORE_HASH,
  afterHash: AFTER_HASH,
  beforeContent: BEFORE_CONTENT,
  afterContent: AFTER_CONTENT,
};
