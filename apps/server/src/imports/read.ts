import { z } from "@hono/zod-openapi";
import { SAVED_REPLY_SHORTCUT_MAX } from "../../../../packages/widget/src/shared.ts";
import { type ImportHttp, SourceError } from "./source.ts";

/** A GET to a tool's API, parsed with `schema`. A shape Dinghy does not read fails the page. */
export async function readAs<T extends z.ZodType>(
  http: ImportHttp,
  url: string,
  schema: T,
  tool: string,
): Promise<z.infer<T>> {
  const parsed = schema.safeParse(await http.json(url));
  if (!parsed.success) throw new SourceError(`${tool}'s answer was not in the shape Dinghy reads.`);
  return parsed.data;
}

/** Seconds since 1970, as tools such as Intercom and Front write times. */
export const fromSeconds = (seconds: number) => new Date(Math.round(seconds * 1000));
/**
 * The account name of a tool that lives at `{name}.{domain}`. The team may paste the name, the host
 * or a URL, such as `https://acme.gorgias.com/api/`.
 */
export const subdomainOf = (domain: string) =>
  z
    .string()
    .trim()
    .toLowerCase()
    .transform((input) =>
      input
        .replace(/^https?:\/\//, "")
        .replace(/[/?#].*$/, "")
        .replace(`.${domain}`, ""),
    )
    .pipe(z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/));

export const basicAuth = (user: string, password: string) =>
  `Basic ${Buffer.from(`${user}:${password}`).toString("base64")}`;

/** A saved reply's shortcut from the title the tool shows, such as `refund-policy`. */
export function shortcutOf(title: string): string {
  return title
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+/, "")
    .slice(0, SAVED_REPLY_SHORTCUT_MAX)
    .replace(/-+$/, "");
}

/** The first of `order` after `current` that the team wants, or null when none is left. */
export function nextStage<Stage extends string>(
  order: readonly Stage[],
  current: Stage | null,
  wants: (stage: Stage) => boolean,
): Stage | null {
  const start = current === null ? 0 : order.indexOf(current) + 1;
  return order.slice(start).find(wants) ?? null;
}

const ROSTER_PAGES_MAX = 100;

/** Check and bot detection need the whole roster before they can match anyone. */
export async function roster<T, Cursor extends string | number>(
  readPage: (at: Cursor | null) => Promise<{ items: T[]; next: Cursor | null }>,
) {
  const people: T[] = [];
  const seen = new Set<Cursor | null>();
  let at: Cursor | null = null;
  do {
    if (seen.size === ROSTER_PAGES_MAX)
      throw new SourceError("The tool returned too many pages of users.");
    if (seen.has(at)) throw new SourceError("The tool repeated a page of users.");
    seen.add(at);
    const page = await readPage(at);
    people.push(...page.items);
    at = page.next;
  } while (at !== null);
  return people;
}
