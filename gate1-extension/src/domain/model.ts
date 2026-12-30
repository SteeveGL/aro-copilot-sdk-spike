export const FLOW_ID = "copilot-marker-v1" as const;
export const CANONICAL_RELATIVE_PATH = "fixtures/copilot-marker.ts" as const;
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

export const LIFECYCLE_STATES = [
  "drafted",
  "proposed",
  "awaiting approval",
  "approved",
  "rejected",
  "expired",
  "cancelled",
  "applying",
  "applied",
  "outcome unknown",
  "failed",
  "stale",
  "compensation proposed",
  "compensated",
  "reconciliation required",
  "abandoned",
] as const;

export type LifecycleState = (typeof LIFECYCLE_STATES)[number];
export type GateOneState = Extract<
  LifecycleState,
  "drafted" | "proposed" | "awaiting approval" | "cancelled"
>;

export interface RosterMember {
  name: "Implementer" | "Reviewer";
  role: string;
  active: boolean;
  primary: boolean;
}

export interface Roster {
  schemaVersion: 1;
  name: string;
  authorizedApprover: string;
  members: RosterMember[];
}

export interface Proposal {
  proposalId: string;
  requestId: string;
  workspaceId: string;
  workspaceRoot: string;
  canonicalRelativePath: typeof CANONICAL_RELATIVE_PATH;
  beforeHash: typeof BEFORE_HASH;
  beforeContent: typeof BEFORE_CONTENT;
  afterHash: typeof AFTER_HASH;
  afterContent: typeof AFTER_CONTENT;
  operationKind: "replace-file-if-unchanged";
  authorizedApprover: string;
  createdAt: string;
  expiresAt: string;
  singleUse: true;
  idempotencyKey: string;
}

export interface AuditEvent {
  schemaVersion: 1;
  sequence: number;
  timestamp: string;
  requestId: string;
  proposalId: string | null;
  idempotencyKey: string | null;
  rosterMember: "Implementer" | null;
  state: LifecycleState;
  kind: string;
  targetHash: string | null;
  details: Record<string, unknown>;
}

export interface RequestState {
  schemaVersion: 1;
  requestId: string;
  flowId: typeof FLOW_ID;
  state: GateOneState;
  rosterMember: "Implementer";
  routingReason: string;
  proposal: Proposal;
}

export interface AuditRecord {
  request: RequestState;
  events: AuditEvent[];
}

export interface AppSnapshot {
  gate: "Gate 1";
  roster: Roster;
  requests: RequestState[];
  activeRequestId: string | null;
  audit: AuditEvent[];
}

export const DEFAULT_ROSTER: Roster = {
  schemaVersion: 1,
  name: "POC roster",
  authorizedApprover: "",
  members: [
    {
      name: "Implementer",
      role: "Copilot-backed session for the marker operation",
      active: true,
      primary: true,
    },
    {
      name: "Reviewer",
      role: "Optional future review role",
      active: false,
      primary: false,
    },
  ],
};
