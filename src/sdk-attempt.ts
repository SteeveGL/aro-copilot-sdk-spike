import { CopilotClient, type SessionEvent } from "@microsoft/copilot-sdk";
import { authorizeToolCall, createApplyTool, TOOL_NAME } from "./apply-tool.ts";
import type { ApplyToolDependencies } from "./apply-tool.ts";
import type { ApplyToolArgs, Proposal } from "./contract.ts";
import type { ProposalLedger } from "./ledger.ts";

export interface SdkAttemptResult {
  sessionId: string;
  reply: string | null;
  events: SessionEvent[];
}

export function proposalToolArgs(proposal: Proposal): ApplyToolArgs {
  return {
    proposalId: proposal.proposalId,
    workspaceId: proposal.workspaceId,
    idempotencyKey: proposal.idempotencyKey,
    canonicalRelativePath: proposal.canonicalRelativePath,
    beforeHash: proposal.beforeHash,
    afterHash: proposal.afterHash,
  };
}

export async function createToolSession(
  client: CopilotClient,
  ledger: ProposalLedger,
  authorizedApprover: string,
  sessionId: string,
  events: SessionEvent[],
  toolDependencies: Omit<ApplyToolDependencies, "ledger" | "authorizedApprover"> = {},
) {
  const proposal = ledger.state.proposal;
  const tool = createApplyTool({
    ledger,
    authorizedApprover,
    ...toolDependencies,
  });
  return client.createSession({
    sessionId,
    model: process.env.COPILOT_MODEL ?? "claude-sonnet-5.5",
    workingDirectory: proposal.workspaceRoot,
    filesystem: { trackFileChanges: false },
    execution: { maxToolTurns: 3 },
    tools: {
      definitions: [tool],
      availableTools: [`custom:${TOOL_NAME}`],
    },
    permissions: {
      onRequest: async () => ({
        kind: "reject",
        feedback: "No general permissions are granted",
      }),
    },
    hooks: {
      enableHostHooks: false,
      enableRepositoryHooks: false,
      handlers: {
        onPreToolUse: async (input, invocation) => {
          if (input.toolName !== TOOL_NAME) {
            return {
              permissionDecision: "deny",
              permissionDecisionReason: `Unexpected tool: ${input.toolName}`,
            };
          }
          try {
            authorizeToolCall(input.toolArgs as ApplyToolArgs, {
              ledger,
              authorizedApprover,
            });
            await ledger.record("tool-approved-by-hook", ledger.state.status, {
              sessionId: invocation.sessionId,
              toolCallId: input.toolCallId ?? null,
              toolName: input.toolName,
              scope: input.toolArgs,
            });
            return { permissionDecision: "allow" };
          } catch (error) {
            return {
              permissionDecision: "deny",
              permissionDecisionReason:
                error instanceof Error ? error.message : String(error),
            };
          }
        },
      },
    },
    events: {
      streaming: true,
      onEvent: (event) => events.push(event),
    },
  });
}

export function exactToolPrompt(proposal: Proposal): string {
  return [
    "You are the Aro Implementer for one exact operation.",
    `Call ${TOOL_NAME} exactly once with these exact JSON arguments:`,
    JSON.stringify(proposalToolArgs(proposal)),
    "Do not inspect, explain, edit, or use any other tool.",
    "After the tool returns, reply only with: DONE",
  ].join("\n");
}

export async function stopClient(client: CopilotClient): Promise<void> {
  const errors = await client.stop();
  if (errors.length > 0) throw new AggregateError(errors, "Copilot client shutdown failed");
}
