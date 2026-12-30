import {
  randomUUID,
} from "node:crypto";
import {
  chmod,
  lstat,
  open,
  readFile,
  rename,
  unlink,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { defineTool, type Tool } from "@microsoft/copilot-sdk";
import {
  assertToolArgsMatchProposal,
  canonicalTargetPath,
  hashContent,
  type ApplyToolArgs,
} from "./contract.ts";
import type { ProposalLedger } from "./ledger.ts";

const TOOL_NAME = "apply_poc_file";

export interface ApplyToolDependencies {
  ledger: ProposalLedger;
  authorizedApprover: string;
  failureInjection?: ApplyToolFailureInjection;
}

export type ApplyToolFailureMode =
  | "fail-before-write"
  | "fail-after-write"
  | "wait-for-abort"
  | "exit-after-write";

export interface ApplyToolFailureInjection {
  mode: ApplyToolFailureMode;
  attempt?: number;
  onAttemptStarted?: () => void;
}

export interface ApplyToolResult {
  status: "applied" | "compensated" | "already-applied";
  proposalId: string;
  idempotencyKey: string;
  beforeHash: string;
  afterHash: string;
  attempt: number;
}

function authorizationError(
  ledger: ProposalLedger,
  authorizedApprover: string,
  now: Date,
): string | null {
  const { proposal, approval, status } = ledger.state;
  if (status === "applied" || status === "compensated") return null;
  if (
    status === "failed" ||
    status === "stale" ||
    status === "cancelled" ||
    status === "outcome unknown" ||
    status === "reconciliation required"
  ) {
    return `Proposal cannot execute from terminal or uncertain state ${status}`;
  }
  if (approval?.decision !== "approved") return "Proposal is not approved";
  if (proposal.authorizedApprover !== authorizedApprover) {
    return "Proposal is bound to a different authenticated approver";
  }

  if (approval.approver !== proposal.authorizedApprover) {
    return "Approval was issued by the wrong approver";
  }
  if (now.getTime() > Date.parse(proposal.expiresAt)) return "Approval expired";
  if (!proposal.singleUse) return "Proposal approval is not single-use";
  return null;
}

function shouldInject(
  injection: ApplyToolFailureInjection | undefined,
  attempt: number,
): boolean {
  return injection !== undefined && (injection.attempt ?? 1) === attempt;
}

async function fsyncPath(directory: string): Promise<void> {
  const handle = await open(directory, "r");
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function atomicReplace(targetPath: string, content: string, mode: number): Promise<void> {
  const directory = path.dirname(targetPath);
  const temporaryPath = path.join(
    directory,
    `.copilot-marker.${process.pid}.${randomUUID()}.tmp`,
  );
  try {
    await writeFile(temporaryPath, content, { encoding: "utf8", flag: "wx" });
    await chmod(temporaryPath, mode);
    const temporaryHandle = await open(temporaryPath, "r");
    try {
      await temporaryHandle.sync();
    } finally {
      await temporaryHandle.close();
    }
    await rename(temporaryPath, targetPath);
    await fsyncPath(directory);
  } catch (error) {
    await unlink(temporaryPath).catch(() => undefined);
    throw error;
  }
}

export function authorizeToolCall(
  args: ApplyToolArgs,
  dependencies: ApplyToolDependencies,
  now = new Date(),
): void {
  const { ledger } = dependencies;
  const { proposal } = ledger.state;
  assertToolArgsMatchProposal(args, proposal);
  const error = authorizationError(ledger, dependencies.authorizedApprover, now);
  if (error) throw new Error(error);
}

export function createApplyTool(dependencies: ApplyToolDependencies): Tool<ApplyToolArgs> {
  return defineTool<ApplyToolArgs>(TOOL_NAME, {
    title: "Apply approved POC file replacement",
    description:
      "Apply the exact single-use approved replacement in the immutable Aro proposal. Do not call this tool for any other action.",
    parameters: {
      type: "object",
      additionalProperties: false,
      properties: {
        proposalId: { type: "string" },
        workspaceId: { type: "string" },
        idempotencyKey: { type: "string" },
        canonicalRelativePath: { type: "string" },
        beforeHash: { type: "string" },
        afterHash: { type: "string" },
      },
      required: [
        "proposalId",
        "workspaceId",
        "idempotencyKey",
        "canonicalRelativePath",
        "beforeHash",
        "afterHash",
      ],
    },
    idempotent: true,
    skipPermission: true,
    defer: "never",
    handler: async (args, invocation) => {
      const { ledger } = dependencies;
      const state = ledger.state;
      authorizeToolCall(args, dependencies);
      if (invocation.signal?.aborted) {
        await ledger.markUnknown("Tool invocation was aborted before execution");
        throw new Error("Tool invocation was aborted before execution");
      }

      const targetPath = await canonicalTargetPath(
        state.proposal.workspaceRoot,
        state.proposal.canonicalRelativePath,
      );
      const existingStat = await lstat(targetPath);
      if (!existingStat.isFile() || existingStat.isSymbolicLink()) {
        throw new Error(`Target is not a normal file: ${targetPath}`);
      }
      const currentContent = await readFile(targetPath);
      const currentHash = hashContent(currentContent);
      await ledger.recordHash(currentHash);

      if (
        currentHash === state.proposal.afterHash &&
        (state.status === "applied" || state.status === "compensated")
      ) {
        return {
          status: "already-applied",
          proposalId: state.proposal.proposalId,
          idempotencyKey: state.proposal.idempotencyKey,
          beforeHash: state.proposal.beforeHash,
          afterHash: state.proposal.afterHash,
          attempt: state.attempts,
        } satisfies ApplyToolResult;
      }
      await ledger.beginAttempt(invocation.sessionId, invocation.toolCallId);
      if (currentHash !== state.proposal.beforeHash) {
        await ledger.markStale(currentHash);
        throw new Error(`Stale precondition; observed ${currentHash}`);
      }
      await invocation.reportProgress?.(
        "Hash precondition verified; applying approved replacement.",
      );
      const injection = dependencies.failureInjection;
      const inject = shouldInject(injection, ledger.state.attempts);
      if (inject) injection?.onAttemptStarted?.();

      try {
        if (inject && injection?.mode === "fail-before-write") {
          await ledger.markFailed("Injected tool failure before the write");
          throw new Error("Injected tool failure before the write");
        }
        if (inject && injection?.mode === "wait-for-abort") {
          await new Promise<never>((_resolve, reject) => {
            if (invocation.signal?.aborted) {
              reject(new Error("Tool invocation was aborted after start"));
              return;
            }
            invocation.signal?.addEventListener(
              "abort",
              () => reject(new Error("Tool invocation was aborted after start")),
              { once: true },
            );
          });
        }
        if (invocation.signal?.aborted) {
          throw new Error("Tool invocation was aborted before atomic replacement");
        }
        await atomicReplace(targetPath, state.proposal.afterContent, existingStat.mode);
        if (inject && injection?.mode === "exit-after-write") {
          process.exit(86);
        }
        if (inject && injection?.mode === "fail-after-write") {
          throw new Error("Injected disconnect ambiguity after the write");
        }
        const postContent = await readFile(targetPath);
        const postHash = hashContent(postContent);
        if (postHash !== state.proposal.afterHash) {
          await ledger.markUnknown(`Postcondition mismatch: ${postHash}`);
          throw new Error(`Postcondition mismatch: ${postHash}`);
        }
        await ledger.markApplied(postHash);
        return {
          status: ledger.state.terminalStatus,
          proposalId: state.proposal.proposalId,
          idempotencyKey: state.proposal.idempotencyKey,
          beforeHash: state.proposal.beforeHash,
          afterHash: state.proposal.afterHash,
          attempt: ledger.state.attempts,
        } satisfies ApplyToolResult;
      } catch (error) {
        if (ledger.state.status !== "outcome unknown") {
          if (ledger.state.status === "failed") {
            // A known pre-side-effect failure remains classified as failed.
          } else if (inject && injection?.mode === "wait-for-abort") {
            await ledger.markCancelled(error instanceof Error ? error.message : String(error));
          } else {
            await ledger.markUnknown(
              error instanceof Error ? error.message : String(error),
            );
          }
        }
        throw error;
      }
    },
  });
}

export { TOOL_NAME };
