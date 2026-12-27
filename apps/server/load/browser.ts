// Measures the operator app and the widget in a real Chromium on the e2e server, and prints one JSON
// line: the inbox's requests and time to its first row, warm, warm with network latency, and cold
// on a slow CPU; a thread switch's time, script time and requests, and with latency its contact
// load; the time to open a thread of 450 messages; and the widget's requests for a new and a
// returning visitor. The server is on this machine, so a request costs no round trip
// unless the latency run adds one. It needs the Postgres and Valkey that the e2e tests use.
// Usage: node apps/server/load/browser.ts [runs]
import { type BrowserContext, chromium, type Page, type Request } from "@playwright/test";
import { startE2EServer } from "../test/e2e-server.ts";

const RUNS = Number(process.argv[2] ?? 5);
const CONVERSATIONS = 40;
/** How long the network must stay quiet for a page to count as loaded. */
const QUIET_MS = 1500;
/** A mid-range phone runs scripts about this many times slower than a laptop. */
const CPU_SLOWDOWN = 4;
/** A round trip from an operator in Europe to a server in another European country. */
const LATENCY_MS = 50;
/** Long enough for a switch's other loads, and shorter than any timer of the app. */
const SWITCH_SETTLE_MS = 500;
/** A long support thread: more than four pages of 100 messages. */
const LONG_THREAD_MESSAGES = 450;
const LONG_THREAD_LAST = `Perf long ${LONG_THREAD_MESSAGES - 1}`;
const SNIPPET = '<script src="{{API}}/widget/loader.js" data-key="{{PUBLIC_KEY}}" async></script>';

const server = await startE2EServer({
  "/plain": { html: `<!doctype html><title>Host</title><h1>Host</h1>${SNIPPET}` },
});
await server.createOperator("perf@example.com");
// Seeded first, so it is the last row, and the rows the switches use stay short threads.
await server.seedConversations(1, "Perf long");
await server.visitorBurst(
  Array.from({ length: LONG_THREAD_MESSAGES - 1 }, (_, index) => `Perf long ${index + 1}`),
);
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
    bytes: () => done.reduce((sum, { bytes }) => sum + bytes, 0),
    async quiet() {
      while (performance.now() - last < QUIET_MS) await page.waitForTimeout(100);
    },
  };
}

const median = (values: number[]) => {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  const middle = sorted[Math.floor(sorted.length / 2)];
  return middle === undefined ? null : Math.round(middle);
};
const pathOf = (request: Request) =>
  new URL(request.url()).pathname.replace(/[0-9a-f-]{36}/g, ":id");

/** Opens the app in a new page of `context`, and answers the time to its first row. */
async function firstRow(context: BrowserContext, appUrl: string, setUp?: (page: Page) => unknown) {
  const page = await context.newPage();
  await setUp?.(page);
  const recorded = recorder(page);
  const started = performance.now();
  await page.goto(appUrl);
  await page.locator(".row").first().waitFor();
  return { page, recorded, ms: performance.now() - started, bytesAtRow: recorded.bytes() };
}

/**
 * Clicks a row in the page itself and answers the time until the thread shows its text. Playwright's
 * own click waits for the row to hold still, which took more time than the switch. A negative index
 * counts from the last row. `shown` is where the text must be: a log that still loads hides it.
 */
const openThread = (page: Page, index: number, text: string, shown = ".thread") =>
  page.evaluate(
    ([index, text, shown]) =>
      new Promise<number>((resolve, reject) => {
        const shows = () =>
          [...document.querySelectorAll(shown)].some((thread) =>
            thread.textContent?.includes(text),
          );
        const rows = document.querySelectorAll<HTMLElement>(".row");
        const row = rows[index < 0 ? rows.length + index : index];
        // Each would hang or answer at once, so the run stops instead.
        if (row === undefined || text === "" || shows()) {
          reject(new Error(`Row ${index} cannot open a thread showing "${text}"`));
          return;
        }
        const started = performance.now();
        Reflect.set(window, "perfClickAt", started);
        // A thread that fails to load would leave the run waiting for ever.
        const deadline = setTimeout(() => {
          observer.disconnect();
          reject(new Error(`The thread showing "${text}" did not open`));
        }, 10_000);
        const observer = new MutationObserver(() => {
          if (!shows()) return;
          observer.disconnect();
          clearTimeout(deadline);
          resolve(performance.now() - started);
        });
        observer.observe(document.body, { childList: true, subtree: true, characterData: true });
        // A mouse click, with a click count, as the app tells it from a key and focuses the reply.
        row.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }));
      }),
    [index, text, shown] as const,
  );
const SHOWN_LOG = ".thread .log:not(.loading)";

/** The time from the last click in `openThread` to the end of the thread's contact load. */
const contactLoadMs = (page: Page) =>
  page.evaluate(() => {
    const clickAt = Number(Reflect.get(window, "perfClickAt"));
    const ends = performance
      .getEntriesByType("resource")
      .filter((entry) => /\/contacts\/[0-9a-f-]{36}$/.test(new URL(entry.name).pathname))
      .filter((entry) => entry.startTime >= clickAt)
      .map((entry) => (entry as PerformanceResourceTiming).responseEnd - clickAt);
    return ends.length === 0 ? Number.NaN : Math.max(...ends);
  });

const inbox = { requests: [] as number[], apiRequests: [] as number[], bytes: [] as number[] };
const firstRowMs: number[] = [];
const latencyFirstRowMs: number[] = [];
const latencySwitchMs: number[] = [];
const latencyContactMs: number[] = [];
const longThreadMs: number[] = [];
const latencyLongThreadMs: number[] = [];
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
  const signIn = await context.newPage();
  await signIn.goto(await server.signInLink("perf@example.com"));
  await signIn.getByRole("button", { name: "Sign in" }).click();
  await signIn.getByRole("button", { name: "Your account" }).waitFor();
  const appUrl = signIn.url();
  // Closed, so its stream and timers do not share the page measured next.
  await signIn.close();

  // A new context with the session and an empty HTTP cache, on a slow CPU: the first visit after
  // a release, on a phone. Bytes count up to the first row, so the loads after it are left out.
  const cold = await browser.newContext({ storageState: await context.storageState() });
  const coldRun = await firstRow(cold, appUrl, async (page) => {
    const cdp = await cold.newCDPSession(page);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: CPU_SLOWDOWN });
  });
  coldFirstRowMs.push(coldRun.ms);
  coldBytes.push(coldRun.bytesAtRow);
  await cold.close();

  // The warm cache with a round trip on each request, where every request after another waits.
  const latency = await firstRow(context, appUrl, async (page) => {
    const cdp = await context.newCDPSession(page);
    await cdp.send("Network.emulateNetworkConditions", {
      offline: false,
      latency: LATENCY_MS,
      downloadThroughput: -1,
      uploadThroughput: -1,
    });
  });
  latencyFirstRowMs.push(latency.ms);
  await latency.recorded.quiet();
  const shortText = ((await latency.page.locator(".row").nth(1).textContent()) ?? "").match(
    /Perf message \d+/,
  )?.[0];
  latencySwitchMs.push(await openThread(latency.page, 1, shortText ?? "", SHOWN_LOG));
  await latency.recorded.quiet();
  latencyContactMs.push(await contactLoadMs(latency.page));
  latencyLongThreadMs.push(await openThread(latency.page, -1, LONG_THREAD_LAST, SHOWN_LOG));
  await latency.page.close();

  // Signed in, with a warm HTTP cache, as an operator's next visit is.
  const { page: visit, recorded, ms } = await firstRow(context, appUrl);
  firstRowMs.push(ms);
  await recorded.quiet();
  const api = recorded.done.filter(({ request }) =>
    new URL(request.url()).pathname.startsWith("/v1/"),
  );
  inbox.requests.push(recorded.done.length);
  inbox.apiRequests.push(api.length);
  inbox.bytes.push(recorded.bytes());
  apiPaths = api.map(({ request }) => pathOf(request));

  const rows = visit.locator(".row");
  const textOf = async (index: number) =>
    ((await rows.nth(index).textContent()) ?? "").match(/Perf message \d+/)?.[0] ?? "";
  const first = await textOf(0);
  const second = await textOf(1);
  await openThread(visit, 0, first);
  await recorded.quiet();
  const before = recorded.done.length;
  // Chrome's own count of the time spent running scripts.
  const cdp = await context.newCDPSession(visit);
  await cdp.send("Performance.enable");
  const scriptSeconds = async () =>
    (await cdp.send("Performance.getMetrics")).metrics.find(
      (metric) => metric.name === "ScriptDuration",
    )?.value ?? 0;
  const scriptBefore = await scriptSeconds();
  switchMs.push(await openThread(visit, 1, second));
  // The switch's other loads, such as the contact, land within this, and no timer fires in it.
  await visit.waitForTimeout(SWITCH_SETTLE_MS);
  switchScriptMs.push((await scriptSeconds()) - scriptBefore);
  await recorded.quiet();
  const during = recorded.done.slice(before);
  switchRequests.push(during.length);
  for (const { request } of during) {
    const { responseEnd } = request.timing();
    // Playwright gives -1 when it has no timing.
    if (pathOf(request).endsWith("/messages") && responseEnd >= 0) messagesMs.push(responseEnd);
  }
  switchPaths = during.map(({ request }) => pathOf(request));
  switchBackMs.push(await openThread(visit, 0, first));
  await recorded.quiet();
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: CPU_SLOWDOWN });
  slowSwitchMs.push(await openThread(visit, 1, second));
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
  await recorded.quiet();
  longThreadMs.push(await openThread(visit, -1, LONG_THREAD_LAST, SHOWN_LOG));
  await context.close();
}

const launcherMs: number[] = [];
const widgetRequests: number[] = [];
const widgetBytes: number[] = [];
const returningRequests: number[] = [];
const returningStreams: number[] = [];
let returningPaths: string[] = [];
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

  // The same visitor after a chat, on the next page of the site, with the chat closed.
  await page.getByRole("button", { name: "Open chat" }).click();
  await page.getByRole("textbox", { name: "Your message" }).fill("Hello");
  await page.keyboard.press("Enter");
  await recorded.quiet();
  await page.close();
  const next = await context.newPage();
  const asked: string[] = [];
  next.on("request", (request) => {
    if (request.url().startsWith(server.apiOrigin)) asked.push(pathOf(request));
  });
  await next.goto(`${server.hostOrigin}/plain`);
  await recorder(next).quiet();
  returningRequests.push(asked.length);
  returningStreams.push(asked.filter((path) => path.endsWith("/stream")).length);
  returningPaths = asked.map((path) => path.replace(/wk_\w+/, ":key"));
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
      latencyFirstRowMs: median(latencyFirstRowMs),
      coldSlowCpuFirstRowMs: median(coldFirstRowMs),
      coldBytesAtFirstRow: median(coldBytes),
      apiPaths,
    },
    threadSwitch: {
      toOtherMs: median(switchMs),
      backMs: median(switchBackMs),
      slowCpuMs: median(slowSwitchMs),
      latencyMs: median(latencySwitchMs),
      latencyContactMs: median(latencyContactMs),
      longThreadMs: median(longThreadMs),
      latencyLongThreadMs: median(latencyLongThreadMs),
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
      returningRequests: median(returningRequests),
      returningStreams: median(returningStreams),
      returningPaths,
    },
  }),
);
process.exit(0);
