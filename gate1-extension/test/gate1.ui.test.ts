import assert from "node:assert/strict";
import {
  ActivityBar,
  By,
  ViewContent,
  VSBrowser,
  WebElement,
  WebviewView,
} from "vscode-extension-tester";

const VISIBLE_LIFECYCLE = [
  "drafted",
  "proposed",
  "awaiting approval",
  "approved",
  "rejected",
  "expired",
  "cancelled",
  "applying",
  "applied",
  "outcome unknown",
  "failed",
  "stale",
  "compensation proposed",
  "compensated",
  "reconciliation required",
  "abandoned",
] as const;

type SectionName = "Roster" | "Request" | "State" | "Audit";
type WebviewAction<T> = (webview: InstanceType<typeof WebviewView>) => Promise<T>;

async function openAro(): Promise<ViewContent> {
  const control = await new ActivityBar().getViewControl("Aro");
  assert.ok(control, "Aro activity-bar view is not visible");
  const sidebar = await control.openView();
  return sidebar.getContent();
}

async function inSection<T>(
  content: ViewContent,
  name: SectionName,
  action: WebviewAction<T>,
): Promise<T> {
  const section = await content.getSection(name);
  assert.equal(await section.getTitle(), name, `${name} section is not visible`);
  await section.expand(10_000);
  const webview = new WebviewView(section);
  await webview.switchToFrame(20_000);
  try {
    await VSBrowser.instance.driver.wait(async () => {
      const bodies = await webview.findWebElements(
        By.css(`body[data-view="${name.toLowerCase()}"]`),
      );
      return bodies.length === 1;
    }, 20_000);
    return await action(webview);
  } finally {
    await webview.switchBack();
  }
}

async function text(webview: InstanceType<typeof WebviewView>, selector: string): Promise<string> {
  return (await webview.findWebElement(By.css(selector))).getText();
}

async function waitFor(
  webview: InstanceType<typeof WebviewView>,
  selector: string,
): Promise<WebElement> {
  await VSBrowser.instance.driver.wait(async () => {
    return (await webview.findWebElements(By.css(selector))).length > 0;
  }, 20_000);
  return webview.findWebElement(By.css(selector));
}

describe("Gate 1 VS Code GUI", function () {
  this.timeout(180_000);

  it("renders and persists the real Gate 1 webview flow", async () => {
    let content = await openAro();
    const sections = await content.getSections();
    assert.deepEqual(
      (await Promise.all(sections.map((section) => section.getTitle()))).sort(),
      ["Audit", "Request", "Roster", "State"],
      "Aro activity view does not expose all four Gate 1 sections",
    );
    console.log("GATE1_UI activity=Aro sections=Roster,Request,State,Audit");

    await inSection(content, "Roster", async (webview) => {
      assert.equal(await text(webview, "h2"), "Roster");
      assert.equal(
        await text(webview, '#roster-form button[type="submit"]'),
        "Save roster",
      );
      const name = await webview.findWebElement(By.css('input[name="name"]'));
      const approver = await webview.findWebElement(By.css('input[name="approver"]'));
      const implementer = await webview.findWebElement(By.css("#implementer"));
      const reviewer = await webview.findWebElement(By.css("#reviewer"));
      assert.equal(await implementer.getAttribute("checked"), "true");
      assert.equal(await reviewer.getAttribute("checked"), null);

      await implementer.click();
      await approver.clear();
      await (await webview.findWebElement(By.css('#roster-form button[type="submit"]'))).click();
      const validationNotice = await waitFor(webview, "#feedback.notice--error");
      assert.match(
        await validationNotice.getText(),
        /Authorized approver is required/,
        "Invalid roster feedback should explain the validation failure",
      );

      await implementer.click();
      await name.clear();
      await name.sendKeys("Gate 1 UI roster");
      await approver.clear();
      await approver.sendKeys("octocat");
      await (await webview.findWebElement(By.css('#roster-form button[type="submit"]'))).click();
      const successNotice = await waitFor(webview, "#feedback.notice--info");
      assert.match(await successNotice.getText(), /Success\s+Roster saved\./);
      assert.equal(
        await (
          await webview.findWebElement(By.css('#roster-form button[type="submit"]'))
        ).getText(),
        "Save roster",
      );
      console.log("GATE1_UI roster_form=rendered save=completed approver=octocat");
    });

    await inSection(content, "Request", async (webview) => {
      assert.match(await text(webview, "h2"), /^POC request$/);
      assert.equal(await text(webview, "#launch"), "Launch request");
      await (await webview.findWebElement(By.css("#launch"))).click();
      await waitFor(webview, ".proposal-summary");
      const summary = await text(webview, ".proposal-summary");
      assert.match(summary, /Awaiting approval: awaiting approval/);
      assert.match(summary, /Routed to: Implementer/);
      assert.match(summary, /Proposal: proposal-/);
      assert.match(
        summary,
        /Active primary Implementer is the only eligible member for copilot-marker-v1/,
      );
      assert.match(
        summary,
        /does not authenticate, approve, invoke Copilot, or execute the file replacement/,
      );
      console.log("GATE1_UI launch=completed state=awaiting-approval route=Implementer");
    });

    const ids = await inSection(content, "State", async (webview) => {
      assert.equal(await text(webview, "h2"), "State");
      const body = await text(webview, "#app");
      assert.match(body, /awaiting approval/);
      for (const state of VISIBLE_LIFECYCLE) {
        assert.ok(body.includes(state), `Lifecycle vocabulary is missing "${state}"`);
      }
      const monos = await webview.findWebElements(By.css(".mono"));
      const requestId = await monos[0]?.getText();
      const proposalId = await monos[1]?.getText();
      assert.ok(requestId, "Request ID is not rendered");
      assert.ok(proposalId, "Proposal ID is not rendered");
      console.log(`GATE1_UI state=awaiting-approval request=${requestId}`);
      return { requestId, proposalId };
    });

    await inSection(content, "Audit", async (webview) => {
      assert.equal(await text(webview, "h2"), "Audit");
      const rows = await webview.findWebElements(By.css("tbody tr"));
      assert.equal(rows.length, 3, "Gate 1 audit should contain exactly three initial events");
      const rendered = await Promise.all(rows.map((row) => row.getText()));
      for (const kind of [
        "request-drafted",
        "immutable-proposal-created",
        "awaiting-gate-2-approval-integration",
      ]) {
        assert.ok(
          rendered.some((row) => row.includes(kind)),
          `Audit event "${kind}" is not rendered`,
        );
      }
      console.log(`GATE1_UI audit=rendered events=${rows.length}`);
    });

    await VSBrowser.instance.reloadWindow();
    content = await openAro();

    await inSection(content, "Roster", async (webview) => {
      assert.equal(
        await (await webview.findWebElement(By.css('input[name="name"]'))).getAttribute("value"),
        "Gate 1 UI roster",
      );
      assert.equal(
        await (await webview.findWebElement(By.css('input[name="approver"]'))).getAttribute(
          "value",
        ),
        "octocat",
      );
    });

    await inSection(content, "State", async (webview) => {
      const body = await text(webview, "#app");
      assert.ok(body.includes(ids.requestId));
      assert.ok(body.includes(ids.proposalId));
      assert.match(body, /awaiting approval/);
    });

    await inSection(content, "Audit", async (webview) => {
      const rows = await webview.findWebElements(By.css("tbody tr"));
      assert.equal(rows.length, 3);
      const body = await text(webview, "tbody");
      assert.match(body, /request-drafted/);
      assert.match(body, /immutable-proposal-created/);
    });
    console.log(
      `GATE1_UI reload=persisted request=${ids.requestId} proposal=${ids.proposalId}`,
    );
  });
});
