import type { AppSnapshot, Roster } from "../domain/model.ts";

export type AroViewKind = "roster" | "request" | "state" | "audit";

export type HostMessage =
  | { type: "snapshot"; snapshot: AppSnapshot }
  | { type: "notice"; message: string; level: "info" | "error" };

export type ClientMessage =
  | { type: "ready" }
  | { type: "saveRoster"; roster: Roster }
  | { type: "launchRequest" }
  | { type: "cancelRequest"; requestId: string }
  | { type: "refresh" };
