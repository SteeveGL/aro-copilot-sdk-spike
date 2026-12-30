# Copilot Gate 0 report

**Decision: PASS**

Generated 2026-12-30T18:35:40.525Z with @microsoft/copilot-sdk@2.0.16, runtime 1.0.129, protocol 4.

## Evidence

- PASS: `rejection`
- PASS: `wrong-approver`
- PASS: `expiry`
- PASS: `happy`
- PASS: `duplicateIdempotency`
- PASS: `compensation`
- PASS: `modifiedPostimageCompensation`
- PASS: `postStartCancellation`
- PASS: `timeoutUnknown`
- PASS: `timeoutResume`
- PASS: `toolSideFailure`
- PASS: `ambiguousAfterHash`
- PASS: `abruptProcess`
- PASS: `stalePrecondition`
- PASS: `coldResume`

The runner captured SDK lifecycle/tool events under `spike-state/`, durable
append-only proposal ledgers, target hashes, attempt/session/tool
identifiers, and classifications for completed, failed, stale, cancelled,
and outcome-unknown paths.

## Validated boundary

Copilot SDK owns the authoritative session and model/tool dispatch. Aro owns
the immutable proposal, approval, app tool, idempotency ledger,
hash-preconditioned atomic replacement, reconciliation, and compensation.

## Limitations

- sendAndWait timeout stops waiting only; it does not abort agent work.
- post-start cancellation is cooperative and does not imply rollback.
- the SDK does not provide cross-process atomic CAS for the local file; the app tool enforces the documented hash check and atomic replacement.

## Reproduction

Run `npm ci && npm run build && npm test && npm run spike:scenarios` in an
authenticated Copilot SDK environment. Raw evidence is retained in the
run directory referenced by `evidence/gate-0-latest.json` and is ignored by
Git; the report and structured summary remain inspectable.

## Official references

- https://docs.github.com/copilot/how-tos/copilot-sdk
- https://github.com/github/copilot-sdk
