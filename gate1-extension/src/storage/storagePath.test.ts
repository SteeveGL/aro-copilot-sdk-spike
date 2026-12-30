import assert from "node:assert/strict";
import test from "node:test";
import { resolveStoragePath } from "./storagePath.ts";

test("activation uses workspace storage when a folder is open", () => {
  assert.equal(
    resolveStoragePath("/workspace/storage/aro", "/global/storage/aro"),
    "/workspace/storage/aro",
  );
});

test("activation falls back to global storage when no folder is open", () => {
  assert.equal(
    resolveStoragePath(undefined, "/global/storage/aro"),
    "/global/storage/aro",
  );
});
