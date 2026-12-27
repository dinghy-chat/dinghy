import { z } from "@hono/zod-openapi";
import { readAs, roster } from "./read.ts";
import type { Imported, ImportHttp, ImportSource } from "./source.ts";

const PER_PAGE = 100;
const SAMPLE_IDS = 3;
/** Freshchat lists users only with a filter, so the import asks for those created since then. */
const FIRST_CREATED = "2000-01-01T00:00:00.000Z";
/** Standalone accounts, and Freshchat inside a Freshworks suite. */
const HOSTS = /^[a-z0-9-]+(\.[a-z0-9-]+)*\.(freshchat|myfreshworks)\.com$/;

const FreshchatCredential = z.object({
  /**
   * The account's API URL that Freshchat shows next to the token. Only its origin is kept, which
   * parses to itself, as the worker parses the sealed credential again.
   */
  apiUrl: z
    .string()
    .trim()
    .refine(
      (input) => {
        const url = URL.canParse(input) ? new URL(input) : null;
        return url?.protocol === "https:" && url.port === "" && HOSTS.test(url.hostname);
      },
      { message: "Use the https API URL Freshchat shows." },
    )
    .transform((input) => new URL(input).origin),
  token: z.string().trim().min(1).max(4000),
});
type FreshchatCredential = z.infer<typeof FreshchatCredential>;

const User = z.object({
  id: z.string(),
  email: z.string().nullish(),
  first_name: z.string().nullish(),
  last_name: z.string().nullish(),
  reference_id: z.string().nullish(),
  created_time: z.string().nullish(),
  properties: z.array(z.object({ name: z.string(), value: z.unknown() })).nullish(),
});
type User = z.infer<typeof User>;

const Pagination = z.object({ total_items: z.number(), total_pages: z.number() });
const Users = z.object({ users: z.array(User), pagination: Pagination });

const fullName = (person: {
  first_name?: string | null | undefined;
  last_name?: string | null | undefined;
}) => [person.first_name, person.last_name].filter(Boolean).join(" ");

const read = <T extends z.ZodType>(http: ImportHttp, url: string, schema: T) =>
  readAs(http, url, schema, "Freshchat");

const usersUrl = (credential: FreshchatCredential, until: string, page: number) =>
  `${credential.apiUrl}/v2/users?created_from=${FIRST_CREATED}&created_to=${until}&items_per_page=${PER_PAGE}&page=${page}`;

function contactItem(user: User): Imported {
  const attributes = Object.fromEntries(
    (user.properties ?? []).flatMap(({ name, value }) =>
      typeof value === "string" && value !== "" ? [[name, value]] : [],
    ),
  );
  return {
    kind: "contact",
    sourceId: user.id,
    email: user.email ?? null,
    name: fullName(user) || null,
    appUserId: user.reference_id ?? null,
    attributes,
    createdAt: user.created_time ? new Date(user.created_time) : null,
  };
}

/**
 * Freshchat's API, with the account's API URL and token: contacts and teammates. Freshchat has no
 * account-wide list of conversations, so chat history stays in Freshchat.
 */
export const freshchatSource: ImportSource<FreshchatCredential> = {
  credential: FreshchatCredential,
  account: (credential) => new URL(credential.apiUrl).hostname,
  api: (credential) => ({
    origin: credential.apiUrl,
    headers: { authorization: `Bearer ${credential.token}` },
  }),
  async check(credential, http) {
    const agents = await roster(async (at: number | null) => {
      const page = at ?? 1;
      const result = await read(
        http,
        `${credential.apiUrl}/v2/agents?items_per_page=${PER_PAGE}${page === 1 ? "" : `&page=${page}`}`,
        z.object({
          pagination: Pagination.pick({ total_pages: true }).nullish(),
          agents: z.array(
            z.object({
              id: z.string(),
              email: z.string().nullish(),
              first_name: z.string().nullish(),
              last_name: z.string().nullish(),
            }),
          ),
        }),
      );
      const more = result.pagination
        ? page < result.pagination.total_pages
        : result.agents.length === PER_PAGE;
      return { items: result.agents, next: more ? page + 1 : null };
    });
    const users = await read(http, usersUrl(credential, new Date().toISOString(), 1), Users);
    return {
      counts: { contacts: users.pagination.total_items },
      sampleAppUserIds: users.users.flatMap((user) => user.reference_id || []).slice(0, SAMPLE_IDS),
      teammates: agents.map((agent) => ({
        sourceId: agent.id,
        name: fullName(agent) || (agent.email ?? ""),
        email: agent.email ?? null,
      })),
    };
  },
  async page({ cursor, credential, bring, http }) {
    if (!bring.has("contacts")) return { items: [], next: null };
    const page = typeof cursor?.page === "number" ? cursor.page : 1;
    // The end of the window is fixed at the start, so a page never shifts under the import.
    const until = typeof cursor?.until === "string" ? cursor.until : new Date().toISOString();
    const users = await read(http, usersUrl(credential, until, page), Users);
    const isLast = users.users.length === 0 || page >= users.pagination.total_pages;
    return {
      items: users.users.map(contactItem),
      next: isLast ? null : { page: page + 1, until },
    };
  },
};
