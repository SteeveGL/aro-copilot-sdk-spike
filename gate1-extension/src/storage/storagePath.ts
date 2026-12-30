export function resolveStoragePath(
  workspaceStoragePath: string | undefined,
  globalStoragePath: string,
): string {
  return workspaceStoragePath ?? globalStoragePath;
}
