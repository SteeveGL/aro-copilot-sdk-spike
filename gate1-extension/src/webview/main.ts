import {
  AFTER_CONTENT,
  AFTER_HASH,
  BEFORE_CONTENT,
  BEFORE_HASH,
  LIFECYCLE_STATES,
  type AppSnapshot,
  type AuditEvent,
  type RequestState,
  type Roster,
} from "../domain/model.ts";
import type {
  AroViewKind,
  ClientMessage,
  HostMessage,
} from "./protocol.ts";

declare const acquireVsCodeApi: () => {
  postMessage(message: ClientMessage): void;
  getState(): unknown;
  setState(state: unknown): void;
};

const vscode = acquireVsCodeApi();
const app = document.querySelector("#app") as HTMLElement | null;
const view = document.body.dataset.view as AroViewKind;
if (!app) throw new Error("Aro app root is missing");
const root = app;
let feedback: Extract<HostMessage, { type: "notice" }> | undefined;
let rosterSaving = false;

function escape(value: unknown): string {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function formatTime(value: string): string {
  return new Date(value).toLocaleString();
}

function activeRequest(snapshot: AppSnapshot): RequestState | undefined {
  return snapshot.requests.find((request) => request.requestId === snapshot.activeRequestId);
}

function renderRoster(snapshot: AppSnapshot): void {
  const roster = snapshot.roster;
  root.innerHTML = `
    <form id="roster-form" class="card" novalidate>
      <h2>Roster</h2>
      <p class="muted">One active member is allowed for this POC.</p>
      <label>Roster name<input name="name" required value="${escape(roster.name)}"></label>
      <label>Authorized approver<input name="approver" required value="${escape(roster.authorizedApprover)}" placeholder="Stable authenticated account identifier"></label>
      ${memberRow(roster, "Implementer")}
      ${memberRow(roster, "Reviewer")}
      <button type="submit" ${rosterSaving ? "disabled" : ""}>${rosterSaving ? "Saving…" : "Save roster"}</button>
    </form>
  `;
  const form = document.querySelector<HTMLFormElement>("#roster-form");
  form?.addEventListener("submit", (event) => {
    event.preventDefault();
    const data = new FormData(form);
    const next: Roster = {
      schemaVersion: 1,
      name: String(data.get("name") ?? ""),
      authorizedApprover: String(data.get("approver") ?? ""),
      members: [
        {
          name: "Implementer",
          role: "Copilot-backed session for the marker operation",
          active: data.get("implementer") === "on",
          primary: true,
        },
        {
          name: "Reviewer",
          role: "Optional future review role",
          active: data.get("reviewer") === "on",
          primary: false,
        },
      ],
    };
    rosterSaving = true;
    feedback = undefined;
    const button = form.querySelector<HTMLButtonElement>('button[type="submit"]');
    if (button) {
      button.disabled = true;
      button.textContent = "Saving…";
    }
    renderFeedback();
    vscode.postMessage({ type: "saveRoster", roster: next });
  });
}

function memberRow(roster: Roster, name: "Implementer" | "Reviewer"): string {
  const member = roster.members.find((candidate) => candidate.name === name);
  const field = name.toLowerCase();
  return `
    <section class="card">
      <div class="row">
        <input id="${field}" name="${field}" type="checkbox" ${member?.active ? "checked" : ""}>
        <strong>${escape(name)}</strong>
        <span class="muted">${member?.primary ? "Primary" : "Inactive"}</span>
      </div>
      <p class="muted">${escape(member?.role ?? "")}</p>
    </section>`;
}

function renderRequest(snapshot: AppSnapshot): void {
  const request = activeRequest(snapshot);
  root.innerHTML = `
    <section class="card">
      <h2>POC request</h2>
      <p><strong>Apply POC marker</strong></p>
      <p class="muted">Creates a disposable fixture and an immutable proposal. It does not execute the proposal.</p>
      <dl>
        <dt>Target</dt><dd class="mono">fixtures/copilot-marker.ts</dd>
        <dt>Before SHA-256</dt><dd class="mono">${BEFORE_HASH}</dd>
        <dt>After SHA-256</dt><dd class="mono">${AFTER_HASH}</dd>
      </dl>
      <button id="launch">Launch request</button>
    </section>
    ${request ? proposalSummary(request) : ""}
    <section class="card">
      <h3>Exact content</h3>
      <h4>Before</h4><pre>${escape(BEFORE_CONTENT)}</pre>
      <h4>After</h4><pre>${escape(AFTER_CONTENT)}</pre>
    </section>`;
  document.querySelector("#launch")?.addEventListener("click", () => {
    vscode.postMessage({ type: "launchRequest" });
  });
}

function proposalSummary(request: RequestState): string {
  return `
    <section class="notice proposal-summary">
      <p class="status">Awaiting approval: ${escape(request.state)}</p>
      <p><strong>Routed to:</strong> ${escape(request.rosterMember)}</p>
      <p class="muted">${escape(request.routingReason)}</p>
      <p class="mono">Proposal: ${escape(request.proposal.proposalId)}</p>
      <p class="mono">Workspace: ${escape(request.proposal.workspaceRoot)}</p>
      <p class="mono">Expires: ${escape(formatTime(request.proposal.expiresAt))}</p>
      <p class="muted">Gate 1 does not authenticate, approve, invoke Copilot, or execute the file replacement.</p>
    </section>`;
}

function renderState(snapshot: AppSnapshot): void {
  const request = activeRequest(snapshot);
  root.innerHTML = `
    <section class="card">
      <h2>State</h2>
      ${request ? stateDetails(request) : '<p class="muted">Launch the request to create state.</p>'}
    </section>
    <section class="card">
      <h3>Lifecycle vocabulary</h3>
      <p class="muted">Only real Gate 1 states are selected. Later states require Gate 2 or 3 evidence.</p>
      <p>${LIFECYCLE_STATES.map((state) => `<span class="status">${escape(state)}</span>`).join(" · ")}</p>
    </section>`;
  document.querySelector<HTMLButtonElement>("#cancel")?.addEventListener("click", () => {
    if (request) vscode.postMessage({ type: "cancelRequest", requestId: request.requestId });
  });
}

function stateDetails(request: RequestState): string {
  return `
    <p class="status">${escape(request.state)}</p>
    <p><strong>Request</strong> <span class="mono">${escape(request.requestId)}</span></p>
    <p><strong>Proposal</strong> <span class="mono">${escape(request.proposal.proposalId)}</span></p>
    <p><strong>Idempotency key</strong> <span class="mono">${escape(request.proposal.idempotencyKey)}</span></p>
    <p><strong>Target</strong> <span class="mono">${escape(request.proposal.canonicalRelativePath)}</span></p>
    <p><strong>Approver bound</strong> ${escape(request.proposal.authorizedApprover)}</p>
    <p><strong>Expiry</strong> ${escape(formatTime(request.proposal.expiresAt))}</p>
    <p><strong>Observed hash</strong> <span class="mono">${escape(request.proposal.beforeHash)}</span></p>
    ${
      request.state === "awaiting approval"
        ? '<button id="cancel">Cancel request</button>'
        : ""
    }`;
}

function renderAudit(snapshot: AppSnapshot): void {
  root.innerHTML = `
    <section class="card">
      <h2>Audit</h2>
      <p class="muted">Append-only, ordered Gate 1 decision trail.</p>
      ${snapshot.audit.length > 0 ? auditTable(snapshot.audit) : '<p class="muted">No audit events.</p>'}
    </section>`;
}

function auditTable(events: AuditEvent[]): string {
  return `
    <table>
      <thead><tr><th>Time</th><th>State</th><th>Event</th><th>Target</th></tr></thead>
      <tbody>${events.map((event) => `
        <tr>
          <td>${escape(formatTime(event.timestamp))}</td>
          <td>${escape(event.state)}</td>
          <td>
            ${escape(event.kind)}
            <details><summary>Details</summary><pre>${escape(JSON.stringify(event.details, null, 2))}</pre></details>
          </td>
          <td class="mono">${escape(event.targetHash ?? "—")}</td>
        </tr>`).join("")}</tbody>
    </table>`;
}

function render(snapshot: AppSnapshot): void {
  switch (view) {
    case "roster":
      renderRoster(snapshot);
      break;
    case "request":
      renderRequest(snapshot);
      break;
    case "state":
      renderState(snapshot);
      break;
    case "audit":
      renderAudit(snapshot);
      break;
  }
  renderFeedback();
}

function renderFeedback(): void {
  document.querySelector("#feedback")?.remove();
  if (!feedback) return;
  const label = feedback.level === "error" ? "Error" : "Success";
  root.insertAdjacentHTML(
    "afterbegin",
    `<section id="feedback" class="notice notice--${feedback.level}" role="${
      feedback.level === "error" ? "alert" : "status"
    }" aria-live="${feedback.level === "error" ? "assertive" : "polite"}">
      <strong>${label}</strong>
      <p>${escape(feedback.message)}</p>
    </section>`,
  );
}

window.addEventListener("message", (event: MessageEvent<HostMessage>) => {
  if (event.data.type === "snapshot") {
    render(event.data.snapshot);
  } else if (event.data.type === "notice") {
    rosterSaving = false;
    feedback = event.data;
    const submit = document.querySelector<HTMLButtonElement>(
      '#roster-form button[type="submit"]',
    );
    if (submit) {
      submit.disabled = false;
      submit.textContent = "Save roster";
    }
    renderFeedback();
  }
});

vscode.postMessage({ type: "ready" });
