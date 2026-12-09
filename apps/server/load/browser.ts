// Measures the operator app and the widget in a real Chromium on the e2e server, and prints one JSON
// line: the inbox's requests and time to its first row, warm and cold on a slow CPU, a thread
// switch's time, script time and requests, and the widget's requests and time to its launcher.
// It needs the Postgres and Valkey that the e2e tests use.
// Usage: node apps/server/load/browser.ts [runs]
import { chromium, type Page, type Request } from "@playwright/test";
import { startE2EServer } from "../test/e2e-server.ts";

const RUNS = Number(process.argv[2] ?? 5);
const CONVERSATIONS = 40;
/** How long the network must stay quiet for a page to count as loaded. */
const QUIET_MS = 1500;
/** A mid-range phone runs scripts about this many times slower than a laptop. */
const CPU_SLOWDOWN = 4;
/** Long enough for a switch's other loads, and shorter than any timer of the app. */
const SWITCH_SETTLE_MS = 500;
const SNIPPET = '<script src="{{API}}/widget/loader.js" data-key="{{PUBLIC_KEY}}" async></script>';

const server = await startE2EServer({
  "/plain": { html: `<!doctype html><title>Host</title><h1>Host</h1>${SNIPPET}` },
});
await server.createOperator("perf@example.com");
await server.seedConversations(CONVERSATIONS, "Perf");
const browser = await chromium.launch();

/** Records each finished request of `page`, except the event streams, which never finish. */
function recorder(page: Page) {
  const done: { request: Request; bytes: number }[] = [];
  let last = performance.now();
  page.on("requestfinished", async (request) => {
    last = performance.now();
    const sizes = await request.sizes().catch(() => null);
    done.push({ request, bytes: sizes?.responseBodySize ?? 0 });
  });
  page.on("request", () => {
    last = performance.now();
  });
  return {
    done,
    async quiet() {
      while (performance.now() - last < QUIET_MS) await page.waitForTimeout(100);
    },
  };
}

const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  return Math.round(sorted[Math.floor(sorted.length / 2)] ?? 0);
};

const inbox = { requests: [] as number[], apiRequests: [] as number[], bytes: [] as number[] };
const firstRowMs: number[] = [];
const coldFirstRowMs: number[] = [];
const coldBytes: number[] = [];
const switchMs: number[] = [];
const switchBackMs: number[] = [];
const slowSwitchMs: number[] = [];
const switchRequests: number[] = [];
const messagesMs: number[] = [];
const switchScriptMs: number[] = [];
let switchPaths: string[] = [];
let apiPaths: string[] = [];
for (let run = 0; run < RUNS; run++) {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(await server.signInLink("perf@example.com"));
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.getByRole("button", { name: "Your account" }).waitFor();
  const appUrl = page.url();
  // A new context with the session and an empty HTTP cache, on a slow CPU: the first visit after
  // a release, on a phone.
  const cold = await browser.newContext({ storageState: await context.storageState() });
  const coldPage = await cold.newPage();
  const coldCdp = await cold.newCDPSession(coldPage);
  await coldCdp.send("Emulation.setCPUThrottlingRate", { rate: CPU_SLOWDOWN });
  const coldRecorded = recorder(coldPage);
  const coldStarted = performance.now();
  await coldPage.goto(appUrl);
  await coldPage.locator(".row").first().waitFor();
  coldFirstRowMs.push(performance.now() - coldStarted);
  await coldRecorded.quiet();
  coldBytes.push(coldRecorded.done.reduce((sum, { bytes }) => sum + bytes, 0));
  await cold.close();
  // A second page in the same context: signed in, with a warm HTTP cache, as an operator's next
  // visit is.
  const visit = await context.newPage();
  const recorded = recorder(visit);
  const started = performance.now();
  await visit.goto(appUrl);
  await visit.locator(".row").first().waitFor();
  firstRowMs.push(performance.now() - started);
  await recorded.quiet();
  const api = recorded.done.filter(({ request }) =>
    new URL(request.url()).pathname.startsWith("/v1/"),
  );
  inbox.requests.push(recorded.done.length);
  inbox.apiRequests.push(api.length);
  inbox.bytes.push(recorded.done.reduce((sum, { bytes }) => sum + bytes, 0));
  apiPaths = api.map(({ request }) =>
    new URL(request.url()).pathname.replace(/[0-9a-f-]{36}/g, ":id"),
  );

  const rows = visit.locator(".row");
  const open = async (index: number, text: string) => {
    const clicked = performance.now();
    await rows.nth(index).click();
    await visit.locator(".thread").getByText(text, { exact: true }).waitFor();
    return performance.now() - clicked;
  };
  const textOf = async (index: number) =>
    ((await rows.nth(index).textContent()) ?? "").match(/Perf message \d+/)?.[0] ?? "";
  const first = await textOf(0);
  const second = await textOf(1);
  await open(0, first);
  await recorded.quiet();
  const before = recorded.done.length;
  // Chrome's own count of the time spent running scripts, which a timer around a click blurs.
  const visitCdp = await context.newCDPSession(visit);
  await visitCdp.send("Performance.enable");
  const scriptSeconds = async () =>
    (await visitCdp.send("Performance.getMetrics")).metrics.find(
      (metric) => metric.name === "ScriptDuration",
    )?.value ?? 0;
  const scriptBefore = await scriptSeconds();
  switchMs.push(await open(1, second));
  // The switch's other loads, such as the contact, land within this, and no timer fires in it.
  await visit.waitForTimeout(SWITCH_SETTLE_MS);
  switchScriptMs.push((await scriptSeconds()) - scriptBefore);
  await recorded.quiet();
  const during = recorded.done.slice(before);
  switchRequests.push(during.length);
  for (const { request } of during) {
    if (new URL(request.url()).pathname.endsWith("/messages")) {
      messagesMs.push(request.timing().responseEnd);
    }
  }
  switchPaths = during.map(({ request }) =>
    new URL(request.url()).pathname.replace(/[0-9a-f-]{36}/g, ":id"),
  );
  switchBackMs.push(await open(0, first));
  await visitCdp.send("Emulation.setCPUThrottlingRate", { rate: CPU_SLOWDOWN });
  slowSwitchMs.push(await open(1, second));
  await context.close();
}

const launcherMs: number[] = [];
const widgetRequests: number[] = [];
const widgetBytes: number[] = [];
for (let run = 0; run < RUNS; run++) {
  const context = await browser.newContext();
  const page = await context.newPage();
  const recorded = recorder(page);
  const started = performance.now();
  await page.goto(`${server.hostOrigin}/plain`);
  await page.getByRole("button", { name: "Open chat" }).waitFor();
  launcherMs.push(performance.now() - started);
  await recorded.quiet();
  const widget = recorded.done.filter(({ request }) => request.url().startsWith(server.apiOrigin));
  widgetRequests.push(widget.length);
  widgetBytes.push(widget.reduce((sum, { bytes }) => sum + bytes, 0));
  await context.close();
}

await browser.close();
await server.stop();
console.log(
  JSON.stringify({
    runs: RUNS,
    inbox: {
      requests: median(inbox.requests),
      apiRequests: median(inbox.apiRequests),
      bytes: median(inbox.bytes),
      firstRowMs: median(firstRowMs),
      coldSlowCpuFirstRowMs: median(coldFirstRowMs),
      coldBytes: median(coldBytes),
      apiPaths,
    },
    threadSwitch: {
      toOtherMs: median(switchMs),
      backMs: median(switchBackMs),
      slowCpuMs: median(slowSwitchMs),
      scriptMs: median(switchScriptMs.map((seconds) => seconds * 1000)),
      requests: median(switchRequests),
      // From the request's start to its last byte: the part of a switch that is the network.
      messagesRequestMs: median(messagesMs),
      paths: switchPaths,
    },
    widget: {
      requests: median(widgetRequests),
      bytes: median(widgetBytes),
      launcherMs: median(launcherMs),
    },
  }),
);
process.exit(0);
