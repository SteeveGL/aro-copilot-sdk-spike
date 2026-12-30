import { randomBytes } from "node:crypto";
import * as vscode from "vscode";
import type { AroRuntime } from "../application/runtime.ts";
import type { ClientMessage } from "../webview/protocol.ts";
import type { AroViewKind } from "../webview/protocol.ts";
import type { Roster } from "../domain/model.ts";

export class AroWebviewView implements vscode.WebviewViewProvider, vscode.Disposable {
  readonly #subscriptions: vscode.Disposable[] = [];
  #view: vscode.WebviewView | undefined;

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly runtime: AroRuntime,
    private readonly kind: AroViewKind,
  ) {}

  resolveWebviewView(webviewView: vscode.WebviewView): void {
    this.#view = webviewView;
    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [
        vscode.Uri.joinPath(this.extensionUri, "dist"),
        vscode.Uri.joinPath(this.extensionUri, "media"),
      ],
    };
    webviewView.webview.html = this.#html(webviewView.webview);
    this.#subscriptions.push(
      webviewView.webview.onDidReceiveMessage((message: ClientMessage) =>
        this.#onMessage(message),
      ),
    );
    webviewView.onDidDispose(() => {
      this.#view = undefined;
    });
  }

  async refresh(): Promise<void> {
    if (!this.#view) return;
    await this.#view.webview.postMessage({
      type: "snapshot",
      snapshot: await this.runtime.snapshot(),
    });
  }

  async #onMessage(message: ClientMessage): Promise<void> {
    try {
      switch (message.type) {
        case "ready":
        case "refresh":
          await this.refresh();
          break;
        case "saveRoster":
          await this.runtime.saveRoster(message.roster as Roster);
          await this.refresh();
          await this.#notice("Roster saved.", "info");
          break;
        case "launchRequest":
          await this.runtime.launchRequest();
          await vscode.commands.executeCommand("workbench.view.extension.aro");
          await this.#notice("Proposal created. Awaiting Gate 2 approval integration.", "info");
          break;
        case "cancelRequest":
          await this.runtime.cancelRequest(message.requestId);
          await this.#notice("Request cancelled before approval.", "info");
          break;
      }
    } catch (error) {
      await this.#notice(error instanceof Error ? error.message : String(error), "error");
    }
  }

  async #notice(message: string, level: "info" | "error"): Promise<void> {
    await this.#view?.webview.postMessage({ type: "notice", message, level });
    if (level === "error") void vscode.window.showErrorMessage(message);
  }

  #html(webview: vscode.Webview): string {
    const nonce = randomBytes(24).toString("base64");
    const scriptUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.extensionUri, "dist", "webview.js"),
    );
    const styleUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.extensionUri, "media", "webview.css"),
    );
    const csp = [
      "default-src 'none'",
      `img-src ${webview.cspSource} data:`,
      `style-src ${webview.cspSource}`,
      `script-src 'nonce-${nonce}'`,
    ].join("; ");
    return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8">
    <meta http-equiv="Content-Security-Policy" content="${csp}">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <link rel="stylesheet" href="${styleUri}">
    <title>Aro ${this.kind}</title>
  </head>
  <body data-view="${this.kind}">
    <main id="app"><p class="muted">Loading…</p></main>
    <script nonce="${nonce}" src="${scriptUri}"></script>
  </body>
</html>`;
  }

  dispose(): void {
    for (const subscription of this.#subscriptions) subscription.dispose();
  }
}
