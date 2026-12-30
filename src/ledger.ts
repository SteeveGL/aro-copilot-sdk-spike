import { appendFile, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Approval, OperationStatus, Proposal } from "./contract.ts";

export interface LedgerEvent {
  sequence: number;
  timestamp: string;
  proposalId: string;
  idempotencyKey: string;
  rosterMember: "Implementer";
  approvalState: "approved" | "rejected" | "none";
  sessionId: string | null;
  toolCallId: string | null;
  targetHashObserved: string | null;
  status: OperationStatus;
  kind: string;
  details: Record<string, unknown>;
}

export interface LedgerState {
  proposal: Proposal;
  approval: Approval | null;
  status: OperationStatus;
  attempts: number;
  toolCallIds: string[];
  sessionIds: string[];
  lastObservedHash: string | null;
  sequence: number;
  terminalStatus: "applied" | "compensated";
}

export class ProposalLedger {
  readonly #directory: string;
  readonly #statePath: string;
  readonly #eventsPath: string;
  #state: LedgerState;

  private constructor(directory: string, state: LedgerState) {
    this.#directory = directory;
    this.#statePath = path.join(directory, "state.json");
    this.#eventsPath = path.join(directory, "audit.jsonl");
    this.#state = state;
  }

  static async create(
    directory: string,
    proposal: Proposal,
    terminalStatus: "applied" | "compensated" = "applied",
  ): Promise<ProposalLedger> {
    await mkdir(directory, { recursive: false });
    const state: LedgerState = {
      proposal: structuredClone(proposal),
      approval: null,
      status: "proposed",
      attempts: 0,
      toolCallIds: [],
      sessionIds: [],
      lastObservedHash: null,
      sequence: 0,
      terminalStatus,
    };
    const ledger = new ProposalLedger(directory, state);
    await ledger.record("proposal-created", "proposed", {
      rosterMember: "Implementer",
      proposal,
    });
    return ledger;
  }

  static async open(directory: string): Promise<ProposalLedger> {
    const statePath = path.join(directory, "state.json");
    const state = JSON.parse(await readFile(statePath, "utf8")) as LedgerState;
    return new ProposalLedger(directory, state);
  }

  get state(): Readonly<LedgerState> {
    return structuredClone(this.#state);
  }

  async record(
    kind: string,
    status: OperationStatus,
    details: Record<string, unknown> = {},
  ): Promise<void> {
    this.#state.sequence += 1;
    this.#state.status = status;
    const event: LedgerEvent = {
      sequence: this.#state.sequence,
      timestamp: new Date().toISOString(),
      proposalId: this.#state.proposal.proposalId,
      idempotencyKey: this.#state.proposal.idempotencyKey,
      rosterMember: "Implementer",
      approvalState: this.#state.approval?.decision ?? "none",
      sessionId: this.#state.sessionIds.at(-1) ?? null,
      toolCallId: this.#state.toolCallIds.at(-1) ?? null,
      targetHashObserved: this.#state.lastObservedHash,
      status,
      kind,
      details,
    };
    await appendFile(this.#eventsPath, `${JSON.stringify(event)}\n`, {
      encoding: "utf8",
    });
    const temporaryPath = `${this.#statePath}.${process.pid}.tmp`;
    await writeFile(temporaryPath, `${JSON.stringify(this.#state, null, 2)}\n`, {
      encoding: "utf8",
      flag: "wx",
    });
    await rename(temporaryPath, this.#statePath);
  }

  async decide(approval: Approval): Promise<void> {
    if (this.#state.status !== "awaiting approval" && this.#state.status !== "proposed") {
      throw new Error(`Cannot decide proposal in state ${this.#state.status}`);
    }
    this.#state.approval = approval;
    await this.record("approval-decided", approval.decision === "approved" ? "approved" : "rejected", {
      approval,
    });
  }

  async awaitApproval(): Promise<void> {
    await this.record("approval-requested", "awaiting approval");
  }

  async beginAttempt(sessionId: string, toolCallId: string): Promise<void> {
    this.#state.attempts += 1;
    this.#state.sessionIds.push(sessionId);
    this.#state.toolCallIds.push(toolCallId);
    await this.record("tool-attempt-started", "applying", {
      attempt: this.#state.attempts,
      sessionId,
      toolCallId,
      idempotencyKey: this.#state.proposal.idempotencyKey,
    });
  }

  async recordHash(hash: string): Promise<void> {
    this.#state.lastObservedHash = hash;
  }

  async markApplied(hash: string): Promise<void> {
    this.#state.lastObservedHash = hash;
    await this.record("postcondition-verified", this.#state.terminalStatus, { hash });
  }

  async markStale(hash: string): Promise<void> {
    this.#state.lastObservedHash = hash;
    await this.record("stale-precondition", "stale", { hash });
  }

  async markUnknown(error: string): Promise<void> {
    await this.record("outcome-unknown", "outcome unknown", { error });
  }

  async markCancelled(error: string): Promise<void> {
    await this.record("cancellation-observed", "cancelled", { error });
  }

  async markFailed(error: string): Promise<void> {
    await this.record("tool-failed", "failed", { error });
  }

  async rejectAtPreflight(reason: string): Promise<void> {
    await this.record("preflight-rejected", "rejected", { reason });
  }

  async expireAtPreflight(reason: string): Promise<void> {
    await this.record("approval-expired", "expired", { reason });
  }

  async markReconciliationRequired(reason: string): Promise<void> {
    await this.record("reconciliation-required", "reconciliation required", { reason });
  }

  async resumeFromUnobservedBefore(hash: string): Promise<void> {
    this.#state.lastObservedHash = hash;
    await this.record("reconcile-before-state", "approved", { hash });
  }

  async proposeCompensation(): Promise<void> {
    await this.record("compensation-proposed", "compensation proposed");
  }
}
