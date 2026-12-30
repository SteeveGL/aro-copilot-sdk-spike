import { constants } from "node:fs";
import { mkdir, open, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import type {
  AuditEvent,
  RequestState,
  Roster,
} from "../domain/model.ts";
import {
  BEFORE_HASH,
  DEFAULT_ROSTER,
  CANONICAL_RELATIVE_PATH,
  BEFORE_CONTENT,
} from "../domain/model.ts";
import { sha256, validateProposal, validateRoster } from "../domain/flow.ts";

export interface StoredRequest {
  request: RequestState;
  events: AuditEvent[];
}

export class DurableStore {
  readonly #root: string;
  #writeQueue: Promise<void> = Promise.resolve();

  constructor(root: string) {
    this.#root = root;
  }

  async initialize(): Promise<void> {
    await mkdir(this.#root, { recursive: true });
    await mkdir(path.join(this.#root, "roster"), { recursive: true });
    await mkdir(path.join(this.#root, "requests"), { recursive: true });
    await mkdir(path.join(this.#root, "workspaces"), { recursive: true });
    const schemaPath = path.join(this.#root, "schema.json");
    await writeFile(schemaPath, `${JSON.stringify({ schemaVersion: 1 }, null, 2)}\n`, {
      flag: "wx",
    }).catch(async (error: NodeJS.ErrnoException) => {
      if (error.code !== "EEXIST") throw error;
      const schema = JSON.parse(await readFile(schemaPath, "utf8")) as { schemaVersion: number };
      if (schema.schemaVersion !== 1) throw new Error("Unsupported Aro storage schema");
    });
  }

  async loadRoster(): Promise<Roster> {
    const rosterPath = path.join(this.#root, "roster", "roster.json");
    try {
      const roster = JSON.parse(await readFile(rosterPath, "utf8")) as Roster;
      return roster;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      return structuredClone(DEFAULT_ROSTER);
    }
  }

  async saveRoster(roster: Roster): Promise<void> {
    validateRoster(roster);
    await this.#queue(async () => {
      await this.#atomicJson(path.join(this.#root, "roster", "roster.json"), roster);
    });
  }

  async createRequest(
    request: RequestState,
    initialEvents: Omit<AuditEvent, "sequence">[],
  ): Promise<void> {
    validateProposal(request.proposal);
    const requestDirectory = this.#requestDirectory(request.requestId);
    const pendingDirectory = path.join(
      path.dirname(requestDirectory),
      `.pending-${request.requestId}-${process.pid}`,
    );
    await mkdir(pendingDirectory, { recursive: false });
    await this.#queue(async () => {
      let sequence = 0;
      for (const input of initialEvents) {
        sequence += 1;
        await this.#appendEventAt(pendingDirectory, { ...input, sequence });
      }
      await this.#atomicJson(path.join(pendingDirectory, "state.json"), request);
      await rename(pendingDirectory, requestDirectory);
      await this.#syncDirectory(path.dirname(requestDirectory));
    });
  }

  async cancelRequest(requestId: string): Promise<RequestState> {
    return this.#queueResult(async () => {
      const stored = await this.#loadRequest(requestId);
      if (stored.request.state !== "awaiting approval") {
        throw new Error(`Cannot cancel request in state ${stored.request.state}`);
      }
      const next: RequestState = { ...stored.request, state: "cancelled" };
      let targetHash: string | null = null;
      let targetObservation: string | null = null;
      try {
        targetHash = await this.#readTargetHash(next);
      } catch (error) {
        targetObservation = error instanceof Error ? error.message : String(error);
      }
      await this.#appendEvent(requestId, {
        schemaVersion: 1,
        sequence: stored.events.length + 1,
        timestamp: new Date().toISOString(),
        requestId,
        proposalId: next.proposal.proposalId,
        idempotencyKey: next.proposal.idempotencyKey,
        rosterMember: next.rosterMember,
        state: "cancelled",
        kind: "request-cancelled-before-approval",
        targetHash,
        details: {
          reason: "Cancelled before Gate 2 approval integration",
          targetObservation,
        },
      });
      await this.#atomicJson(
        path.join(this.#requestDirectory(requestId), "state.json"),
        next,
      );
      return next;
    });
  }

  async createWorkspace(workspaceId: string): Promise<{
    root: string;
    targetPath: string;
  }> {
    const workspaceBase = path.join(this.#root, "workspaces", workspaceId);
    const root = path.join(workspaceBase, "workspace");
    const targetPath = path.join(root, CANONICAL_RELATIVE_PATH);
    await mkdir(path.dirname(targetPath), { recursive: true });
    await writeFile(targetPath, BEFORE_CONTENT, { encoding: "utf8", flag: "wx" });
    const content = await readFile(targetPath);
    if (sha256(content) !== BEFORE_HASH) {
      throw new Error("Disposable fixture precondition hash mismatch");
    }
    return {
      root: path.resolve(root),
      targetPath: path.resolve(targetPath),
    };
  }

  async listRequests(): Promise<StoredRequest[]> {
    const requestRoot = path.join(this.#root, "requests");
    const { readdir } = await import("node:fs/promises");
    const entries = await readdir(requestRoot, { withFileTypes: true });
    return Promise.all(
      entries
        .filter((entry) => entry.isDirectory() && !entry.name.startsWith(".pending-"))
        .map((entry) => this.#loadRequest(entry.name)),
    );
  }

  async loadRequest(requestId: string): Promise<StoredRequest> {
    return this.#loadRequest(requestId);
  }

  async #loadRequest(requestId: string): Promise<StoredRequest> {
    const directory = this.#requestDirectory(requestId);
    const request = JSON.parse(
      await readFile(path.join(directory, "state.json"), "utf8"),
    ) as RequestState;
    validateProposal(request.proposal);
    const auditPath = path.join(directory, "audit.jsonl");
    let text: string;
    try {
      text = await readFile(auditPath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        throw new Error(`Audit is missing for request ${requestId}`, { cause: error });
      }
      throw error;
    }
    const events = text
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as AuditEvent);
    for (const [index, event] of events.entries()) {
      if (event.sequence !== index + 1 || event.requestId !== requestId) {
        throw new Error(`Audit sequence is corrupt for request ${requestId}`);
      }
    }
    if (events.length > 0 && events.at(-1)?.state !== request.state) {
      request.state = events.at(-1)?.state as RequestState["state"];
    }
    return { request, events };
  }

  #requestDirectory(requestId: string): string {
    if (!/^[a-zA-Z0-9-]+$/.test(requestId)) throw new Error("Invalid request ID");
    return path.join(this.#root, "requests", requestId);
  }

  async #readTargetHash(request: RequestState): Promise<string> {
    const root = path.resolve(request.proposal.workspaceRoot);
    const targetPath = path.resolve(root, request.proposal.canonicalRelativePath);
    if (!targetPath.startsWith(`${root}${path.sep}`)) {
      throw new Error("Proposal target resolves outside the workspace");
    }
    const handle = await open(targetPath, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      if (!(await handle.stat()).isFile()) {
        throw new Error("Proposal target is not a normal file");
      }
      return sha256(await handle.readFile());
    } finally {
      await handle.close();
    }
  }

  async #appendEvent(requestId: string, event: AuditEvent): Promise<void> {
    await this.#appendEventAt(this.#requestDirectory(requestId), event);
  }

  async #appendEventAt(directory: string, event: AuditEvent): Promise<void> {
    const auditPath = path.join(directory, "audit.jsonl");
    const handle = await open(auditPath, "a");
    try {
      await handle.writeFile(`${JSON.stringify(event)}\n`);
      await handle.sync();
    } finally {
      await handle.close();
    }
  }

  async #atomicJson(filePath: string, value: unknown): Promise<void> {
    const temporaryPath = `${filePath}.${process.pid}.tmp`;
    const handle = await open(temporaryPath, "wx");
    try {
      await handle.writeFile(`${JSON.stringify(value, null, 2)}\n`);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temporaryPath, filePath);
    await this.#syncDirectory(path.dirname(filePath));
  }

  async #syncDirectory(directory: string): Promise<void> {
    const handle = await open(directory, "r");
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
  }

  #queue(work: () => Promise<void>): Promise<void> {
    const next = this.#writeQueue.then(work);
    this.#writeQueue = next.catch(() => undefined);
    return next;
  }

  #queueResult<T>(work: () => Promise<T>): Promise<T> {
    const result = this.#writeQueue.then(work);
    this.#writeQueue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
}
