# Aro Copilot SDK Gate 0 spike

This isolated workspace tests the concrete file operation in the Aro VS Code
POC plan without adding implementation code to the documentation-only
`aro-vscode` repository.

## Prerequisites

- Node.js 22.18 or newer
- A GitHub Copilot account available through the supported Copilot SDK
  authentication flow

The default development authentication is the user's signed-in GitHub/Copilot
credential. Automation may use the supported token environment variables
documented by the Copilot SDK. No credential is stored in this workspace.

## Commands

```bash
npm ci
npm run build
npm test
npm run spike:smoke
npm run spike:run
npm run spike:resume -- <session-id-from-spike-run>
npm run spike:scenarios
```

`spike:run` creates a fresh disposable workspace and an append-only audit under
an ignored `spike-state/` directory. The directory contains the disposable
workspace, durable Aro ledger, structured SDK events, and a concise evidence
record. It uses one real Copilot SDK session and one app-owned custom file
tool. The hook denies unexpected tools and verifies the exact immutable
proposal before execution.

## Scenario evidence

`spike:scenarios` is the reproducible Gate 0 runner. It uses real SDK sessions
for approved apply, cancellation, timeout, tool-side failure, ambiguous
outcomes, stale detection, compensation, abrupt process loss, and cold resume.
The app-owned file tool performs deterministic failure injection; rejection,
wrong approver, expiry, and completed-key replay are deterministic
pre-execution or ledger scenarios because the contract requires zero SDK tool
execution in those cases.

Each run preserves structured evidence under `spike-state/` and writes the
inspectable summary to `evidence/gate-0-latest.json` plus the gate decision in
`GATE-0-REPORT.md`. The raw run directory is intentionally ignored.

## Current evidence boundary

The evidence covers authentication, runtime/model discovery, real sessions,
event capture, pre-tool approval, atomic hash-preconditioned apply,
postcondition verification, durable local audit state, policy denial,
completed-key idempotency, cancellation, bounded wait timeout with unknown
classification, abrupt process loss, cold resume, stale preservation,
tool-side failure, ambiguity reconciliation, and separately approved
compensation.

The SDK wait timeout is not an abort: the runner requests cancellation after
the wait expires and records the result as unknown until hash reconciliation.
Post-start cancellation is cooperative and never reported as undo.

## Gate 1 extension

The Gate 1 VS Code extension is implemented in
[`gate1-extension/`](gate1-extension/README.md). It reuses the passed Gate 0
evidence while stopping before approval or Copilot execution.

From this repository root:

```bash
npm ci
npm --prefix gate1-extension ci
npm run gate1:validate
```
