import { writeFile } from "node:fs/promises";
import { CopilotClient, type SessionEvent } from "@microsoft/copilot-sdk";
import { ProposalLedger } from "./ledger.ts";
import {
  createToolSession,
  exactToolPrompt,
  stopClient,
} from "./sdk-attempt.ts";

const mode = process.argv[2];
if (mode === "abrupt") {
  const ledgerDirectory = process.argv[3];
  const sessionId = process.argv[4];
  if (!ledgerDirectory || !sessionId) throw new Error("Missing abrupt arguments");
  const client = new CopilotClient({ mode: "coding-agent" });
  const auth = await client.getAuthStatus();
  if (!auth.isAuthenticated || !auth.login) throw new Error("Copilot authentication required");
  const ledger = await ProposalLedger.open(ledgerDirectory);
  const events: SessionEvent[] = [];
  const session = await createToolSession(
    client,
    ledger,
    auth.login,
    sessionId,
    events,
    { failureInjection: { mode: "exit-after-write" } },
  );
  await session.sendAndWait(
    { prompt: exactToolPrompt(ledger.state.proposal) },
    30_000,
  );
  throw new Error("Abrupt injection did not terminate the process");
}

if (mode === "cold-create") {
  const outputPath = process.argv[3];
  const workspaceRoot = process.argv[4];
  const sessionId = process.argv[5];
  if (!outputPath || !workspaceRoot || !sessionId) {
    throw new Error("Missing cold-create arguments");
  }
  const client = new CopilotClient({ mode: "coding-agent" });
  const events: SessionEvent[] = [];
  try {
    const auth = await client.getAuthStatus();
    if (!auth.isAuthenticated) throw new Error("Copilot authentication required");
    const session = await client.createSession({
      sessionId,
      model: process.env.COPILOT_MODEL ?? "claude-sonnet-5.5",
      workingDirectory: workspaceRoot,
      filesystem: { trackFileChanges: false },
      tools: { availableTools: [] },
      events: { streaming: true, onEvent: (event) => events.push(event) },
    });
    const response = await session.sendAndWait({
      prompt: "Reply only with COLD-CREATED. Do not call a tool.",
    });
    await session.disconnect();
    await writeFile(
      outputPath,
      `${JSON.stringify({
        sessionId,
        reply: response?.data.content ?? null,
        events: events.map((event) => ({ type: event.type, id: event.id })),
      })}\n`,
      "utf8",
    );
  } finally {
    await stopClient(client);
  }
}

if (mode !== "abrupt" && mode !== "cold-create") {
  throw new Error(`Unknown scenario-child mode: ${mode}`);
}
