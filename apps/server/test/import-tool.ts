import { sourceHttp, type Transport, type WireAnswer } from "../src/imports/http.ts";
import type { Imported, ImportSource } from "../src/imports/source.ts";
import type { ImportKind, SourceCursor } from "../src/imports/types.ts";

/** One answer a fake tool gives: a JSON body, raw bytes, or a status with headers. */
export interface ToolAnswer {
  status?: number;
  json?: unknown;
  bytes?: Uint8Array;
  location?: string;
  retryAfter?: string;
}

/** A request the fake tool saw, with the headers and the POST body it carried. */
interface SeenRequest {
  url: string;
  headers: Record<string, string>;
  /** The body of a form POST. */
  form?: string;
  /** The body of a JSON POST. */
  body?: string;
}

export type ToolRoutes = Map<string, ToolAnswer | (() => ToolAnswer | Promise<ToolAnswer>)>;

/**
 * A tool on the internet, for tests: each URL answers from `routes`, which a test may change
 * between runs, or from a function called at the request. A JSON POST's route is the URL, a space
 * and its body; a form POST's route is the URL. An unknown route answers 404.
 */
export function fakeTool(routes: ToolRoutes) {
  const seen: SeenRequest[] = [];
  const transport: Transport = async (url, headers, _signal, payload) => {
    const json = payload?.type === "application/json" ? payload.data : undefined;
    const form = payload?.type === "application/x-www-form-urlencoded" ? payload.data : undefined;
    seen.push({
      url: url.toString(),
      headers,
      ...(form === undefined ? {} : { form }),
      ...(json === undefined ? {} : { body: json }),
    });
    const route = routes.get(json === undefined ? url.toString() : `${url} ${json}`);
    const answer = typeof route === "function" ? await route() : (route ?? { status: 404 });
    const body =
      answer.bytes ??
      (answer.json === undefined ? new Uint8Array() : Buffer.from(JSON.stringify(answer.json)));
    const wire: WireAnswer = {
      status: answer.status ?? 200,
      location: answer.location,
      retryAfter: answer.retryAfter,
      read: async (maxBytes) => (body.byteLength > maxBytes ? null : body),
    };
    return wire;
  };
  return { transport, seen };
}

/** Freshdesk's window test reads past 300 pages. */
const MAX_PAGES = 400;

/** Every page of `source` from the start, as the worker reads them, with the URLs each one read. */
export async function readAllPages<Credential>(
  source: ImportSource<Credential>,
  credential: Credential,
  bring: ImportKind[],
  tool: ReturnType<typeof fakeTool>,
) {
  const http = await sourceHttp(source, credential, tool.transport);
  const items: Imported[] = [];
  const pages: Imported[][] = [];
  let cursor: SourceCursor | null = null;
  for (let count = 0; count < MAX_PAGES; count += 1) {
    const page = await source.page({ cursor, credential, bring: new Set(bring), http });
    items.push(...page.items);
    pages.push(page.items);
    if (page.next === null) return { items, pages, seen: tool.seen.map((one) => one.url) };
    cursor = page.next;
  }
  throw new Error("The import did not end");
}

/** The messages among what a source read. */
export const messagesOf = (items: Imported[]) =>
  items.flatMap((item) => (item.kind === "message" ? [item] : []));
