import { CopilotClient } from "@microsoft/copilot-sdk";

const client = new CopilotClient({ mode: "coding-agent" });
try {
  const status = await client.getStatus();
  const auth = await client.getAuthStatus();
  const models = await client.listModels();
  console.log(
    JSON.stringify(
      {
        runtimeVersion: status.version,
        protocolVersion: status.protocolVersion,
        authenticated: auth.isAuthenticated,
        login: auth.login,
        modelCount: models.length,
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
