import { readFile } from "node:fs/promises";
import { canonicalTargetPath, hashContent } from "./contract.ts";
import type { ProposalLedger } from "./ledger.ts";

export type ReconciliationResult =
  | "applied"
  | "resumable-before"
  | "reconciliation-required";

export async function reconcileByTargetHash(
  ledger: ProposalLedger,
): Promise<ReconciliationResult> {
  const state = ledger.state;
  const targetPath = await canonicalTargetPath(
    state.proposal.workspaceRoot,
    state.proposal.canonicalRelativePath,
  );
  const hash = hashContent(await readFile(targetPath));
  await ledger.recordHash(hash);

  if (hash === state.proposal.afterHash) {
    await ledger.markApplied(hash);
    return "applied";
  }
  if (
    hash === state.proposal.beforeHash &&
    (state.status === "outcome unknown" || state.status === "cancelled")
  ) {
    await ledger.resumeFromUnobservedBefore(hash);
    return "resumable-before";
  }
  await ledger.markReconciliationRequired(
    `Observed target hash ${hash}; expected exact before or after state`,
  );
  return "reconciliation-required";
}
