// Opens streams the way the widget does, sends messages at a fixed rate, and reports the time
// from a send to its delivery. Run it on another machine, or on CPUs the server does not use.
// Usage: node apps/server/load/run.ts <base URL> <public key> <origin> <streams> <messages per second> <seconds>
//   [--image <JPEG file> --image-rate <uploads per second>]
//   [--idle <seconds> --after-open <command> --before-send <command>]
//   [--operator-streams <file from setup.ts --cookies>]
// --idle holds the open streams with no traffic before the sends. The two commands run at the
// start and the end of that wait, so bench.sh can count what the server does while idle.
// --operator-streams opens one operator app stream per session in the file, and reports the time
// from a send to each stream's change for it.
import { execSync } from "node:child_process";
import { randomInt } from "node:crypto";
import { readFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import { parseArgs } from "node:util";

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    image: { type: "string" },
    "image-rate": { type: "string" },
    idle: { type: "string" },
    "after-open": { type: "string" },
    "before-send": { type: "string" },
    "operator-streams": { type: "string" },
  },
});
const [base, key, origin, streamsArg, rateArg, secondsArg] = positionals;
const STREAMS = Number(streamsArg);
const RATE = Number(rateArg);
const SECONDS = Number(secondsArg);
const IMAGE_RATE = Number(values["image-rate"] ?? 0);
const IDLE_SECONDS = Number(values.idle ?? 0);
if (
  base === undefined ||
  key === undefined ||
  origin === undefined ||
  !Number.isSafeInteger(STREAMS) ||
  STREAMS <= 0 ||
  !Number.isFinite(SECONDS) ||
  SECONDS <= 0 ||
  ![RATE, IMAGE_RATE, IDLE_SECONDS].every((n) => Number.isFinite(n) && n >= 0) ||
  (IMAGE_RATE > 0 && values.image === undefined)
) {
  throw new Error(
    "Usage: run.ts <base URL> <public key> <origin> <streams> <rate> <seconds> [--image <file> --image-rate <rate>]",
  );
}
const RESPONSE_WAIT_MS = 10_000;
const SETUP_CONCURRENCY = 25;
const IMAGE = values.image === undefined ? null : readFileSync(values.image);
const OPERATOR_STREAMS =
  values["operator-streams"] === undefined
    ? null
    : (JSON.parse(readFileSync(values["operator-streams"], "utf8")) as {
        workspaceId: string;
        cookies: string[];
      });

const url = new URL(base);
const client = url.protocol === "https:" ? https : http;
const agent = new client.Agent({ keepAlive: true, maxSockets: Number.POSITIVE_INFINITY });

function request(method: string, path: string, token?: string, body?: string) {
  return new Promise<{ status: number; text: string }>((resolve, reject) => {
    const req = client.request(
      {
        agent,
        host: url.hostname,
        port: url.port,
        method,
        path,
        headers: {
          origin,
          ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
      },
      (res) => {
        res.on("error", reject);
        let text = "";
        res.on("data", (chunk) => {
          text += chunk;
        });
        res.on("end", () => resolve({ status: res.statusCode ?? 0, text }));
      },
    );
    req.on("error", reject);
    req.end(body);
  });
}

const latencies: number[] = [];
const closes: Record<string, number> = {};
const errors: Record<string, number> = {};
const count = (bucket: Record<string, number>, name: string) => {
  bucket[name] = (bucket[name] ?? 0) + 1;
};
let open = 0;

function openStream(token: string) {
  return new Promise<void>((resolve, reject) => {
    const req = client.request(
      {
        host: url.hostname,
        port: url.port,
        agent: false,
        path: `/v1/widget/${key}/stream`,
        headers: { origin, authorization: `Bearer ${token}` },
      },
      (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          reject(new Error(`stream status ${res.statusCode}`));
          return;
        }
        open += 1;
        let buffer = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => {
          buffer += chunk;
          for (;;) {
            const end = buffer.indexOf("\n\n");
            if (end === -1) break;
            const block = buffer.slice(0, end);
            buffer = buffer.slice(end + 2);
            if (block.startsWith("event: ready")) resolve();
            const sent = /"body":"t:(\d+)"/.exec(block);
            if (sent?.[1] !== undefined) latencies.push(Date.now() - Number(sent[1]));
            const closed = /"reason":"(\w+)"/.exec(block);
            if (closed?.[1] !== undefined) count(closes, closed[1]);
          }
        });
        res.on("close", () => {
          open -= 1;
          // A stream the server ends before its first ready never opened. After ready, this does nothing.
          reject(new Error("stream closed before ready"));
        });
      },
    );
    req.on("error", reject);
    req.end();
  });
}

// A change names its conversation but not its message, so each stream's changes for a conversation
// pair with that conversation's sends in order. That holds while one conversation's sends never
// overlap: each visitor sends once per streams/rate seconds, far longer than a send takes. A
// conversation with a send that failed, never answered or overlapped the next is left out.
const OPERATOR_SEND_GAP_S = 2;
if (OPERATOR_STREAMS !== null && STREAMS / RATE < OPERATOR_SEND_GAP_S) {
  throw new Error(`--operator-streams needs streams/rate of ${OPERATOR_SEND_GAP_S} s or more`);
}
/** Each visitor's sends, by token, with the answer's time, or null while unanswered or refused. */
const sendsByVisitor = new Map<string, { started: number; answered: number | null }[]>();
const visitorOfConversation = new Map<string, string>();
const operatorChanges: Map<string, number[]>[] = [];
let operatorOpen = 0;

function openOperatorStream(workspaceId: string, cookie: string) {
  const changes = new Map<string, number[]>();
  operatorChanges.push(changes);
  return new Promise<void>((resolve, reject) => {
    const req = client.request(
      {
        host: url.hostname,
        port: url.port,
        agent: false,
        path: `/v1/operator/workspaces/${workspaceId}/stream`,
        headers: { cookie },
      },
      (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          reject(new Error(`operator stream status ${res.statusCode}`));
          return;
        }
        operatorOpen += 1;
        let buffer = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => {
          buffer += chunk;
          for (;;) {
            const end = buffer.indexOf("\n\n");
            if (end === -1) break;
            const block = buffer.slice(0, end);
            buffer = buffer.slice(end + 2);
            if (block.startsWith("event: ready")) resolve();
            if (!block.startsWith("event: change") || !block.includes('"message.created"'))
              continue;
            const conversation = /"conversationId":"([^"]+)"/.exec(block)?.[1];
            if (conversation === undefined) continue;
            const times = changes.get(conversation) ?? [];
            times.push(Date.now());
            changes.set(conversation, times);
          }
        });
        res.on("close", () => {
          operatorOpen -= 1;
          // A stream the server ends before its first ready never opened. After ready, this does nothing.
          reject(new Error("stream closed before ready"));
        });
      },
    );
    req.on("error", reject);
    req.end();
  });
}

async function inBatches(total: number, work: (index: number) => Promise<void>) {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(SETUP_CONCURRENCY, total) }, async () => {
      while (next < total) {
        const index = next;
        next += 1;
        await work(index).catch((error: Error) => count(errors, error.message));
      }
    }),
  );
}

const percentile = (sorted: number[], p: number) =>
  sorted.length === 0 ? null : sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];

const tokens: string[] = [];
const setupStarted = Date.now();
await inBatches(STREAMS, async () => {
  const { status, text } = await request("POST", `/v1/widget/${key}/visitors`);
  if (status !== 201) throw new Error(`visitor status ${status}`);
  const { token } = JSON.parse(text) as { token?: unknown };
  if (typeof token !== "string" || !token) throw new Error("No visitor token");
  tokens.push(token);
});
if (tokens.length === 0) throw new Error(`No visitors created: ${JSON.stringify(errors)}`);
const visitorsMs = Date.now() - setupStarted;

const streamsStarted = Date.now();
await inBatches(tokens.length, async (index) => {
  const token = tokens[index];
  if (token !== undefined) await openStream(token);
});
const streamsMs = Date.now() - streamsStarted;
if (OPERATOR_STREAMS !== null) {
  const { workspaceId, cookies } = OPERATOR_STREAMS;
  await inBatches(cookies.length, async (index) => {
    const cookie = cookies[index];
    if (cookie !== undefined) await openOperatorStream(workspaceId, cookie);
  });
}

if (values["after-open"] !== undefined) execSync(values["after-open"], { stdio: "inherit" });
await new Promise((resolve) => setTimeout(resolve, IDLE_SECONDS * 1000));
if (values["before-send"] !== undefined) execSync(values["before-send"], { stdio: "inherit" });

function uploadImage(token: string, number: number, bytes: Uint8Array) {
  const started = Date.now();
  const signal = AbortSignal.timeout(RESPONSE_WAIT_MS);
  return new Promise<number>((resolve, reject) => {
    const req = client.request(
      {
        signal,
        // Its own connection, as from another browser. A refused upload closes its connection.
        agent: false,
        host: url.hostname,
        port: url.port,
        method: "POST",
        path: `/v1/widget/${key}/uploads?clientId=image-${number}`,
        headers: {
          origin,
          authorization: `Bearer ${token}`,
          "content-type": "image/jpeg",
          "content-length": bytes.length,
          // Each upload from its own address, because the server limits uploads per address.
          "x-forwarded-for": `10.${randomInt(256)}.${randomInt(256)}.${randomInt(1, 255)}`,
        },
      },
      (res) => {
        res.on("error", reject);
        res.on("end", () => resolve(res.statusCode ?? 0));
        res.resume();
      },
    );
    req.on("error", reject);
    req.end(bytes);
  }).then(
    (status) => {
      count(imageStatuses, String(status));
      if (status === 201) imageTimes.push(Date.now() - started);
    },
    (error: Error) => count(imageStatuses, signal.aborted ? "upload timeout" : error.message),
  );
}

let sent = 0;
const SEND_ENABLED = RATE > 0;
let failed = 0;
let sequence = 0;
const sendTimes: number[] = [];
const imageTimes: number[] = [];
const imageStatuses: Record<string, number> = {};
const imageRequests: Promise<void>[] = [];
const sendStarted = Date.now();
const imagesFinished = new Promise<void>((resolve) => {
  if (IMAGE === null || IMAGE_RATE === 0) {
    resolve();
    return;
  }
  let imageNumber = 0;
  const timer = setInterval(() => {
    if (Date.now() - sendStarted >= SECONDS * 1000) {
      clearInterval(timer);
      void Promise.all(imageRequests).then(() => resolve());
      return;
    }
    imageNumber += 1;
    const token = tokens[imageNumber % tokens.length];
    if (token !== undefined) imageRequests.push(uploadImage(token, imageNumber, IMAGE));
  }, 1000 / IMAGE_RATE);
});
await new Promise<void>((resolve) => {
  if (!SEND_ENABLED) {
    resolve();
    return;
  }
  const timer = setInterval(
    () => {
      if (Date.now() - sendStarted >= SECONDS * 1000) {
        clearInterval(timer);
        resolve();
        return;
      }
      const token = tokens[sequence % tokens.length];
      sequence += 1;
      const started = Date.now();
      const visitorSend: { started: number; answered: number | null } = { started, answered: null };
      if (OPERATOR_STREAMS !== null && token !== undefined) {
        sendsByVisitor.set(token, [...(sendsByVisitor.get(token) ?? []), visitorSend]);
      }
      const body = JSON.stringify({ clientId: `load-${sequence}`, body: `t:${started}` });
      request("POST", `/v1/widget/${key}/messages`, token, body)
        .then(({ status, text }) => {
          if (status === 201) {
            sent += 1;
            sendTimes.push(Date.now() - started);
            if (OPERATOR_STREAMS !== null) {
              const { conversationId } = JSON.parse(text) as { conversationId: string };
              visitorSend.answered = Date.now();
              if (token !== undefined) visitorOfConversation.set(conversationId, token);
            }
          } else {
            failed += 1;
            count(errors, `send status ${status}`);
          }
        })
        .catch((error: Error) => {
          failed += 1;
          count(errors, error.message);
        });
    },
    Math.max(1, 1000 / RATE),
  );
});
await imagesFinished;
// A send can still be waiting for its workspace turn after the three-second delivery window.
// Let the responses settle first, with a bound so a stuck server still reports unfinished sends.
const DELIVERY_WAIT_MS = 3000;
const CHECK_MS = 50;
const deadline = Date.now() + RESPONSE_WAIT_MS;
while (sent + failed < sequence && Date.now() < deadline) {
  await new Promise((resolve) => setTimeout(resolve, CHECK_MS));
}
await new Promise((resolve) => setTimeout(resolve, DELIVERY_WAIT_MS));

const delivered = [...latencies].sort((a, b) => a - b);
const toOperators: number[] = [];
const leftOut = new Set<string>();
for (const changes of operatorChanges) {
  for (const [conversation, times] of changes) {
    const visitor = visitorOfConversation.get(conversation);
    const sends = visitor === undefined ? [] : (sendsByVisitor.get(visitor) ?? []);
    const clean = sends.every(
      (send, i) => send.answered !== null && send.answered <= (sends[i + 1]?.started ?? Infinity),
    );
    if (!clean) {
      leftOut.add(conversation);
      continue;
    }
    times.forEach((at, i) => {
      const send = sends[i];
      if (send !== undefined) toOperators.push(at - send.started);
    });
  }
}
toOperators.sort((a, b) => a - b);
const sends = [...sendTimes].sort((a, b) => a - b);
const imagesDone = [...imageTimes].sort((a, b) => a - b);
console.log(
  JSON.stringify({
    streamsRequested: STREAMS,
    streamsOpen: open,
    visitorsMs,
    streamsMs,
    idleSeconds: IDLE_SECONDS,
    rate: RATE,
    seconds: SECONDS,
    sent,
    failed,
    unfinished: sequence - sent - failed,
    delivered: delivered.length,
    deliveryMs: {
      p50: percentile(delivered, 0.5),
      p95: percentile(delivered, 0.95),
      p99: percentile(delivered, 0.99),
      max: delivered.at(-1) ?? null,
    },
    sendMs: { p50: percentile(sends, 0.5), p95: percentile(sends, 0.95) },
    operatorStreamsOpen: operatorOpen,
    operatorDeliveries: toOperators.length,
    operatorConversationsLeftOut: leftOut.size,
    operatorDeliveryMs: {
      p50: percentile(toOperators, 0.5),
      p95: percentile(toOperators, 0.95),
      p99: percentile(toOperators, 0.99),
      max: toOperators.at(-1) ?? null,
    },
    imageRate: IMAGE_RATE,
    imageStatuses,
    imageMs: { p50: percentile(imagesDone, 0.5), p95: percentile(imagesDone, 0.95) },
    closes,
    errors,
  }),
);
process.exit(0);
