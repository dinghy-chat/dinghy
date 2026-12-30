import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { MINUTE_MS } from "../time.ts";
import { guardedLookup, mayFetch, PUBLIC_ONLY } from "../webhooks.ts";
import {
  type ImportHttp,
  type ImportSource,
  RetryLater,
  type SourceApi,
  SourceError,
  type TokenHttp,
} from "./source.ts";

const MAX_REDIRECTS = 3;
const REQUEST_TIMEOUT_MS = 30_000;
/** One API answer is read up to this size. */
const JSON_MAX_BYTES = 10 * 1024 * 1024;
/** What the summary shows of a tool's error answer. */
const ERROR_MAX_BYTES = 2048;
/** A 429 without Retry-After waits this long. */
const DEFAULT_WAIT_MS = MINUTE_MS;
/** A tool that asks to wait longer is tried again after this. */
const MAX_WAIT_MS = 60 * MINUTE_MS;
const USER_AGENT = "DinghyImport/1.0 (+https://dinghy.chat)";
/** Crisp answers 420 for a per-route limit. */
const WAIT_STATUSES = new Set([420, 429, 503]);

/** One hop's answer, before its body is read. */
interface WireAnswer {
  status: number;
  location: string | undefined;
  retryAfter: string | undefined;
  /** The body up to `maxBytes`, or null when it is longer. */
  discard?(): void;
  read(maxBytes: number): Promise<Uint8Array | null>;
}

/** A POST's body and its content type. */
interface Payload {
  type: "application/json" | "application/x-www-form-urlencoded";
  data: string;
}

/** Sends one request, with no redirect: a GET, or a POST of `payload`. Tests replace it to see what each hop carries. */
export type Transport = (
  url: URL,
  headers: Record<string, string>,
  signal: AbortSignal,
  payload?: Payload,
) => Promise<WireAnswer>;

async function readUpTo(response: IncomingMessage, maxBytes: number) {
  const parts: Buffer[] = [];
  let size = 0;
  try {
    for await (const part of response as AsyncIterable<Buffer>) {
      size += part.length;
      if (size > maxBytes) return null;
      parts.push(part);
    }
    return Buffer.concat(parts);
  } finally {
    response.destroy();
  }
}

const header = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);

/** Node's client, with every address the name resolves to checked as a webhook's are. */
const nodeTransport: Transport = (url, headers, signal, payload) => {
  const send = url.protocol === "https:" ? httpsRequest : httpRequest;
  const payloadHeaders = payload === undefined ? {} : { "content-type": payload.type };
  return new Promise((resolve, reject) => {
    send(
      url,
      {
        method: payload === undefined ? "GET" : "POST",
        lookup: guardedLookup(PUBLIC_ONLY),
        signal,
        // A pooled socket skips `lookup`.
        agent: false,
        headers: {
          "user-agent": USER_AGENT,
          "accept-encoding": "identity",
          ...payloadHeaders,
          ...headers,
        },
      },
      (response) =>
        resolve({
          status: response.statusCode ?? 0,
          location: header(response.headers.location),
          retryAfter: header(response.headers["retry-after"]),
          discard: () => response.destroy(),
          read: (maxBytes) => readUpTo(response, maxBytes),
        }),
    )
      .on("error", reject)
      .end(payload?.data);
  });
};

/** When to try again, from Retry-After's seconds or date, within MAX_WAIT_MS. */
export function retryTime(retryAfter: string | undefined, now: number): Date {
  const seconds = Number(retryAfter);
  const date = retryAfter === undefined ? Number.NaN : Date.parse(retryAfter);
  const wait =
    retryAfter !== undefined && Number.isFinite(seconds) && seconds >= 0
      ? seconds * 1000
      : Number.isFinite(date)
        ? date - now
        : DEFAULT_WAIT_MS;
  return new Date(now + Math.min(Math.max(wait, 0), MAX_WAIT_MS));
}

/** The words under a known key, one level down too, as in `{ error: { message } }` or `{ errors: [{ message }] }`. */
function wordsIn(value: unknown, depth: number): string | null {
  if (typeof value === "string") return value === "" ? null : value.slice(0, 200);
  if (Array.isArray(value)) return depth > 0 ? wordsIn(value[0], depth - 1) : null;
  if (typeof value !== "object" || value === null || depth === 0) return null;
  for (const key of ["message", "reason", "error", "errors", "description"]) {
    const words = wordsIn((value as Record<string, unknown>)[key], depth - 1);
    if (words !== null) return words;
  }
  return null;
}

/** The tool's own words from an error answer, when it gives any. */
function toolMessage(bytes: Uint8Array | null): string | null {
  if (bytes === null) return null;
  try {
    return wordsIn(JSON.parse(Buffer.from(bytes).toString("utf8")), 3);
  } catch {
    return null;
  }
}

interface HttpOptions {
  api: SourceApi | null;
  transport?: Transport | undefined;
  now?: () => number;
}

/**
 * The client adapters and the worker use. Every hop passes link-preview's address check, and its
 * name must resolve to public addresses only. The credential goes only to the tool's own API origin
 * over https, so a file on another host, or a redirect away, never gets it. A 429 or a Retry-After
 * throws RetryLater. A POST follows no redirect. A form, which carries a secret of its own, goes only
 * over https and never gets the stored credential.
 */
export function createImportHttp({
  api,
  transport = nodeTransport,
  now = Date.now,
}: HttpOptions): ImportHttp &
  TokenHttp & { file(url: string, maxBytes: number): Promise<Uint8Array> } {
  const credentialFor = (url: URL) =>
    api !== null && url.protocol === "https:" && url.origin === api.origin ? api.headers : null;

  const get = async (
    start: string,
    maxBytes: number,
    needsCredential: boolean,
    payload?: Payload,
  ) => {
    const form = payload?.type === "application/x-www-form-urlencoded";
    if (!URL.canParse(start)) throw new SourceError("The tool gave an address that is not valid.");
    let url = new URL(start);
    for (let redirects = 0; ; redirects += 1) {
      if (!mayFetch(url)) throw new SourceError(`Dinghy does not connect to ${url.host}.`);
      if (form && url.protocol !== "https:") {
        throw new SourceError(`The key goes to ${url.host} only over https.`);
      }
      const credential = form ? null : credentialFor(url);
      if (needsCredential && credential === null) {
        throw new SourceError(`The key goes only to ${api?.origin ?? "the tool"} over https.`);
      }
      const failed = (error: unknown): never => {
        if (error instanceof SourceError || error instanceof RetryLater) throw error;
        if (error instanceof Error && "code" in error && error.code === "EPRIVATE") {
          throw new SourceError("Dinghy cannot connect to a private address.");
        }
        throw new SourceError(
          `Dinghy could not reach ${url.host}. Check the address and try again.`,
        );
      };
      const answer = await transport(
        url,
        credential ?? {},
        AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        payload,
      ).catch(failed);
      if (WAIT_STATUSES.has(answer.status)) {
        if (answer.status !== 503 || answer.retryAfter !== undefined) {
          answer.discard?.();
          throw new RetryLater(retryTime(answer.retryAfter, now()));
        }
      }
      if (answer.status >= 300 && answer.status < 400 && answer.location !== undefined) {
        answer.discard?.();
        if (
          payload !== undefined ||
          redirects === MAX_REDIRECTS ||
          !URL.canParse(answer.location, url)
        ) {
          throw new SourceError(`${url.host} redirected too many times.`);
        }
        url = new URL(answer.location, url);
        continue;
      }
      if (answer.status < 200 || answer.status >= 300) {
        const said = toolMessage(await answer.read(ERROR_MAX_BYTES).catch(failed));
        throw new SourceError(
          `${url.host} answered ${answer.status}${said ? `: ${said}` : "."}`,
          answer.status,
        );
      }
      const body = await answer.read(maxBytes).catch(failed);
      if (body === null) throw new SourceError(`${url.host} sent more than Dinghy reads.`);
      return { body, url: url.href };
    }
  };

  const parse = ({ body }: { body: Uint8Array }) => {
    try {
      return JSON.parse(Buffer.from(body).toString("utf8")) as unknown;
    } catch {
      throw new SourceError("The tool's answer is not JSON.");
    }
  };

  return {
    json: async (url, body) =>
      parse(
        await get(
          url,
          JSON_MAX_BYTES,
          true,
          body === undefined ? undefined : { type: "application/json", data: JSON.stringify(body) },
        ),
      ),
    form: async (url, fields) =>
      parse(
        await get(url, JSON_MAX_BYTES, false, {
          type: "application/x-www-form-urlencoded",
          data: new URLSearchParams(fields).toString(),
        }),
      ),
    page: async (start) => {
      const { body, url } = await get(start, JSON_MAX_BYTES, false);
      return { url, text: Buffer.from(body).toString("utf8") };
    },
    file: async (url, maxBytes) => (await get(url, maxBytes, false)).body,
  };
}

/** The client for one source's page or Check, after any token trade its `api` needs. */
export async function sourceHttp<Credential>(
  source: ImportSource<Credential>,
  credential: Credential,
  transport: Transport | undefined,
) {
  const api = await source.api(credential, createImportHttp({ api: null, transport }));
  return createImportHttp({ api, transport });
}
