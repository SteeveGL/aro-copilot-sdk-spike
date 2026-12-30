import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, stat } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { AFTER_HASH, BEFORE_HASH, hashContent } from "./contract.ts";
import { createDisposableWorkspace } from "./workspace.ts";

test("fixtures match the hashes committed in the POC plan", () => {
  assert.equal(
    hashContent(`export function fixtureValue(): string {
  return "fixture-before";
}
`),
    BEFORE_HASH,
  );
  assert.equal(
    hashContent(`export function fixtureValue(): string {
  return "fixture-before";
}

export function pocMarker(): string {
  return "aro-copilot-poc-applied";
}
`),
    AFTER_HASH,
  );
});

test("disposable workspace contains only the canonical normal fixture", async () => {
  await mkdir(".test-state", { recursive: true });
  const temporaryRoot = await mkdtemp(path.join(".test-state", "aro-contract-"));
  try {
    const workspace = await createDisposableWorkspace(temporaryRoot);
    const target = await stat(workspace.targetPath);
    assert.equal(target.isFile(), true);
    assert.equal(hashContent(await readFile(workspace.targetPath)), BEFORE_HASH);
    assert.equal(
      workspace.targetPath,
      path.resolve(temporaryRoot, "workspace", "fixtures", "copilot-marker.ts"),
    );
  } finally {
    await rm(temporaryRoot, { recursive: true });
  }
});
