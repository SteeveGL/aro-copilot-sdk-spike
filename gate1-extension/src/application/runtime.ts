import { randomUUID } from "node:crypto";
import type { Event, EventEmitter } from "vscode";
import {
  FLOW_ID,
  type AppSnapshot,
  type AuditEvent,
  type RequestState,
  type Roster,
} from "../domain/model.ts";
import { createProposal, POC_FLOW, sha256, validateRoster } from "../domain/flow.ts";
import { DurableStore } from "../storage/durableStore.ts";

export interface RuntimeChangeEvent {
  readonly kind: "snapshot";
}

export class AroRuntime {
  constructor(
    private readonly store: DurableStore,
    private readonly emitter: EventEmitter<RuntimeChangeEvent>,
  ) {}

  get onDidChange(): Event<RuntimeChangeEvent> {
    return this.emitter.event;
  }

  async snapshot(): Promise<AppSnapshot> {
    const [roster, storedRequests] = await Promise.all([
      this.store.loadRoster(),
      this.store.listRequests(),
    ]);
    const ordered = storedRequests.sort((left, right) =>
      left.request.proposal.createdAt.localeCompare(right.request.proposal.createdAt),
    );
    return {
      gate: "Gate 1",
      roster,
      requests: ordered.map(({ request }) => request),
      activeRequestId: ordered.at(-1)?.request.requestId ?? null,
      audit: ordered
        .flatMap(({ events }) => events)
        .sort((left, right) => left.timestamp.localeCompare(right.timestamp)),
    };
  }

  async saveRoster(roster: Roster): Promise<void> {
    validateRoster(roster);
    await this.store.saveRoster(roster);
    this.emitter.fire({ kind: "snapshot" });
  }

  async launchRequest(): Promise<RequestState> {
    const roster = await this.store.loadRoster();
    validateRoster(roster);
    const requestId = `request-${randomUUID()}`;
    const workspaceId = `workspace-${randomUUID()}`;
    const workspace = await this.store.createWorkspace(workspaceId);
    const proposal = createProposal({
      requestId,
      workspaceId,
      workspaceRoot: workspace.root,
      authorizedApprover: roster.authorizedApprover,
    });
    const routingReason =
      "Active primary Implementer is the only eligible member for copilot-marker-v1.";
    const request: RequestState = {
      schemaVersion: 1,
      requestId,
      flowId: FLOW_ID,
      state: "awaiting approval",
      rosterMember: "Implementer",
      routingReason,
      proposal,
    };
    const targetHash = sha256(proposal.beforeContent);
    const common = {
      schemaVersion: 1 as const,
      requestId,
      proposalId: proposal.proposalId,
      idempotencyKey: proposal.idempotencyKey,
      rosterMember: "Implementer" as const,
      targetHash,
    };
    const timestamp = new Date().toISOString();
    const events: Omit<AuditEvent, "sequence">[] = [
      {
        ...common,
        timestamp,
        state: "drafted",
        kind: "request-drafted",
        details: { flowId: POC_FLOW.id },
      },
      {
        ...common,
        timestamp,
        state: "proposed",
        kind: "immutable-proposal-created",
        details: {
          proposal,
          routingReason,
        },
      },
      {
        ...common,
        timestamp,
        state: "awaiting approval",
        kind: "awaiting-gate-2-approval-integration",
        details: {
          notice: "Gate 1 stops before authentication, approval, or execution.",
        },
      },
    ];
    await this.store.createRequest(request, events);
    this.emitter.fire({ kind: "snapshot" });
    return request;
  }

  async cancelRequest(requestId: string): Promise<void> {
    await this.store.cancelRequest(requestId);
    this.emitter.fire({ kind: "snapshot" });
  }

  dispose(): void {
    this.emitter.dispose();
  }
}
