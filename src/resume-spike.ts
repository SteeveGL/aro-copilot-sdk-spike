import { CopilotClient, type SessionEvent } from "@microsoft/copilot-sdk";

const sessionId = process.argv[2];
if (!sessionId) {
  throw new Error("Usage: npm run spike:resume -- <session-id>");
}

const client = new CopilotClient({ mode: "coding-agent" });
const events: SessionEvent[] = [];
try {
  const auth = await client.getAuthStatus();
  if (!auth.isAuthenticated) {
    throw new Error("A signed-in Copilot account is required to resume the spike");
  }
  const session = await client.resumeSession(sessionId, {
    execution: {
      maxToolTurns: 1,
    },
    tools: {
      availableTools: [],
    },
    permissions: {
      onRequest: async () => ({
        kind: "reject",
        feedback: "Resume proof grants no permissions",
      }),
    },
    events: {
      streaming: true,
      onEvent: (event) => events.push(event),
    },
  });
  const response = await session.sendAndWait({
    prompt: "Reply only with RESUMED. Do not call a tool.",
  });
  await session.disconnect();
  console.log(
    JSON.stringify(
      {
        sessionId,
        reply: response?.data.content ?? null,
        resumeEvents: events
          .filter((event) => event.type === "session.resume" || event.type === "session.start")
          .map((event) => ({ type: event.type, id: event.id })),
        terminalEvents: events
          .filter((event) => event.type === "session.idle" || event.type === "session.shutdown")
          .map((event) => ({ type: event.type, id: event.id })),
      },
      null,
      2,
    ),
  );
} finally {
  const errors = await client.stop();
  if (errors.length > 0) {
    throw new AggregateError(errors, "Copilot client shutdown failed");
  }
}
