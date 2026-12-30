import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { BEFORE_CONTENT, canonicalTargetPath } from "./contract.ts";

export async function createDisposableWorkspace(baseDirectory: string): Promise<{
  root: string;
  targetPath: string;
}> {
  const root = await mkdir(path.join(baseDirectory, "workspace"), { recursive: false }).then(
    () => path.join(baseDirectory, "workspace"),
  );
  const targetPath = await canonicalTargetPathAfterSetup(root);
  await writeFile(targetPath, BEFORE_CONTENT, { encoding: "utf8", flag: "wx" });
  return { root, targetPath };
}

async function canonicalTargetPathAfterSetup(root: string): Promise<string> {
  const fixtures = path.join(root, "fixtures");
  await mkdir(fixtures, { recursive: false });
  return canonicalTargetPath(root);
}
