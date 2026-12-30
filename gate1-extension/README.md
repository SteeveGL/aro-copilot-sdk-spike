# Aro for VS Code

Aro is a proposed GUI-first VS Code extension for defining one agent roster,
routing work, recording decisions, and presenting approval and recovery
controls. This directory contains the Gate 1 VS Code extension proof of concept (POC).
The Gate 0 Copilot SDK evidence is retained in the parent spike repository.

The POC makes the GitHub Copilot SDK the first harness candidate, but it will
not treat SDK capabilities as proven until a real spike validates the
integration. If the spike passes, Copilot is authoritative for sessions, model
calls, and tool execution. Aro remains authoritative for the roster, routing,
approvals, user interface, and audit.

## Start here

- [POC plan and phase gates](https://github.com/Aro-AgentRosterOrchestrator/aro-vscode/blob/main/docs/poc-plan.md)
- [Architecture and ownership boundaries](https://github.com/Aro-AgentRosterOrchestrator/aro-vscode/blob/main/docs/architecture.md)
- [Copilot SDK integration spike](https://github.com/Aro-AgentRosterOrchestrator/aro-vscode/blob/main/docs/copilot-integration-spike.md)
- [Contributing](https://github.com/Aro-AgentRosterOrchestrator/aro-vscode/blob/main/CONTRIBUTING.md)
- [Security policy](SECURITY.md)

## MVP boundary

The first vertical slice is:

- one repository;
- one configured roster with one active Copilot-backed **Implementer** (an
  optional **Reviewer** is defined only for later phases and is inactive);
- one real, end-to-end flow: a Copilot SDK session changes one existing
  fixture file in a disposable workspace by adding the exact
  `pocMarker()` function described in the [POC plan](docs/poc-plan.md);
- visible routing, approval, execution, and recovery state; and
- a durable audit record of the decisions made.

The proposal and approval bind the disposable workspace, canonical relative
path, complete before and after content and SHA-256 hashes, operation kind,
authorized approver, expiry, and single-use permission. Execution uses an
idempotency key, a matching-hash precondition, and an atomic write. Compensation
is a separately approved inverse proposal; it restores the exact preimage only
when the file still has the forward proposal's after-hash. This POC therefore
does not promise generic rollback or overwrite subsequent user changes.

The GUI is the daily interaction surface. A CLI may support development,
diagnostics, and automation, but it is not the daily UI. The POC explicitly
does not use Copilot Chat command markers as an inter-agent bridge and does
not use `vscode.lm` as the orchestration harness.

## Status

Gate 0 passed against `@microsoft/copilot-sdk` 2.0.16. Gate 1 provides the
extension shell, one-roster editor, request, state, and append-only audit
views. Gate 1 deliberately stops at `awaiting approval`; it does not wire
Copilot approval or execution.

## Develop Gate 1

```bash
npm ci
npm run check:gate0
npm run typecheck
npm run lint
npm test
npm run build
```

On Linux with Xvfb and `unzip` available, run the real Extension Host GUI
integration test with:

```bash
npm run test:ui
```

The Linux UI runner requires `xvfb` and `unzip`.

The test installs the packaged extension into a downloaded VS Code instance,
starts it without a folder open, drives the Aro activity-bar webviews through
ExTester/Selenium, and reloads the window to verify durable global-storage
roster, proposal, routing, state, and audit data.

From this directory, launch VS Code with the extension using:

```bash
code --extensionDevelopmentPath="$PWD"
```

## Official references

- [GitHub Copilot SDK documentation](https://docs.github.com/copilot/how-tos/copilot-sdk)
- [GitHub Copilot SDK source](https://github.com/github/copilot-sdk)
- [VS Code Extension API](https://code.visualstudio.com/api)
