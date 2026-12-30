import * as vscode from "vscode";
import { AroRuntime } from "./application/runtime.ts";
import { DurableStore } from "./storage/durableStore.ts";
import { resolveStoragePath } from "./storage/storagePath.ts";
import { AroWebviewView } from "./views/AroWebviewView.ts";

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const storagePath = resolveStoragePath(
    context.storageUri?.fsPath,
    context.globalStorageUri.fsPath,
  );
  const store = new DurableStore(storagePath);
  await store.initialize();
  const emitter = new vscode.EventEmitter<{ readonly kind: "snapshot" }>();
  const runtime = new AroRuntime(store, emitter);
  const providers = [
    new AroWebviewView(context.extensionUri, runtime, "roster"),
    new AroWebviewView(context.extensionUri, runtime, "request"),
    new AroWebviewView(context.extensionUri, runtime, "state"),
    new AroWebviewView(context.extensionUri, runtime, "audit"),
  ];
  const viewIds = ["aro.roster", "aro.request", "aro.state", "aro.audit"];
  for (const [index, provider] of providers.entries()) {
    const viewId = viewIds[index];
    if (!viewId) throw new Error("Aro view registration is incomplete");
    context.subscriptions.push(
      vscode.window.registerWebviewViewProvider(viewId, provider),
      provider,
    );
  }
  const changeSubscription = runtime.onDidChange(() => {
    void Promise.all(providers.map((provider) => provider.refresh()));
  });
  context.subscriptions.push(
    changeSubscription,
    runtime,
    vscode.commands.registerCommand("aro.open", async () => {
      await vscode.commands.executeCommand("workbench.view.extension.aro");
    }),
    vscode.commands.registerCommand("aro.refresh", async () => {
      await Promise.all(providers.map((provider) => provider.refresh()));
    }),
  );
}

export function deactivate(): void {}
