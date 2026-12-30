import { readFile } from "node:fs/promises";
import path from "node:path";

const evidencePath = path.resolve(
  process.cwd(),
  "../evidence/gate-0-latest.json",
);
const evidence = JSON.parse(await readFile(evidencePath, "utf8"));
const required = [
  "rejection",
  "wrong-approver",
  "expiry",
  "happy",
  "duplicateIdempotency",
  "compensation",
  "modifiedPostimageCompensation",
  "postStartCancellation",
  "timeoutUnknown",
  "toolSideFailure",
  "ambiguousAfterHash",
  "abruptProcess",
  "stalePrecondition",
  "coldResume",
];
if (evidence.gate !== "pass") {
  throw new Error(`Gate 0 is ${String(evidence.gate)}`);
}
const missing = required.filter((name) => !evidence.passedScenarioNames.includes(name));
if (missing.length > 0) {
  throw new Error(`Gate 0 evidence is missing: ${missing.join(", ")}`);
}
console.log(`Gate 0 evidence: PASS (${required.length} required scenarios)`);
