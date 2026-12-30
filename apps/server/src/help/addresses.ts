import { randomBytes } from "node:crypto";
import { z } from "@hono/zod-openapi";

// The addresses of the help center's pages, with no domain: `/en/article/get-a-refund-1fkjw73/`.
// They have the shape of Crisp's, so an imported page keeps its address and a new one looks the same.

/** A language as an address writes it, such as `en` or `pt-br`. */
export const Locale = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z]{2,3}(-[a-z0-9]{2,8}){0,2}$/)
  .openapi({ description: "A language, such as `en` or `pt-br`" });

/** The name in the default address. It is also a DNS label. */
export const Slug = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$/);

/** Names that could pass for a part of Dinghy itself. */
export const RESERVED_SLUGS = new Set(
  "admin api app apps assets billing blog cdn chat cloud dashboard demo dinghy docs files help img images login mail mcp news security settings signin signup smtp static status support www".split(
    " ",
  ),
);

/** A longer address is no page of a help center. An index of Postgres holds this many bytes. */
export const PATH_MAX = 1000;
const TITLE_IN_ADDRESS_MAX = 80;
const CODE_LENGTH = 8;

/** The words of a title for an address: lower case, no accents, dashes between words. */
export function slugOf(title: string, max = TITLE_IN_ADDRESS_MAX): string {
  const words = title
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .normalize("NFC");
  if (words.length <= max) return words;
  const cut = words.slice(0, max + 1);
  const end = cut.lastIndexOf("-");
  return cut.slice(0, end > 0 ? end : max);
}

/** The short ID at the end of a new page's address. */
export const newCode = (): string =>
  Array.from(randomBytes(CODE_LENGTH), (byte) => (byte % 36).toString(36)).join("");

/** One spelling of an address, so `/é` and `/%C3%A9` name the same page. Null when it has none. */
export function normalPath(path: string): string | null {
  try {
    const normal = encodeURI(decodeURI(path).normalize("NFC")).replace(/%25([0-9a-f]{2})/gi, "%$1");
    return normal.startsWith("/") && normal.length <= PATH_MAX ? normal : null;
  } catch {
    return null;
  }
}

export type PageKind = "article" | "category";

export const pagePath = (kind: PageKind, locale: string, title: string, code: string): string => {
  const words = slugOf(title);
  return encodeURI(`/${locale}/${kind}/${words === "" ? "" : `${words}-`}${code}/`);
};
export const homePath = (locale: string) => `/${locale}/`;
/** The language whose home page an address may be, also as Zendesk writes it. */
export const homeNamedBy = (path: string): string | null =>
  /^(?:\/hc)?\/([a-z0-9-]+)\/?$/i.exec(path)?.[1]?.toLowerCase() ?? null;

/** What can follow a language in an address of this help center or an old one. */
const AFTER_LANGUAGE = /^\/(?:$|(?:articles?|category|collections)\/|search\/?$|llms\.txt$)/;

/**
 * A request's path inside the help center. A site that shows it in a folder may pass the folder's
 * name on, or drop it, so `/help/en/` and `/en/` are the same page. When the folder's name is also a
 * language, as in https://acme.com/en, a path that already makes sense stays as it is.
 */
export function pathInside(
  folderUrl: string | null,
  path: string,
  isLanguage: (name: string) => boolean,
): string {
  if (folderUrl === null) return path;
  const folder = new URL(folderUrl).pathname;
  if (path !== folder && !path.startsWith(`${folder}/`)) return path;
  const rest = path.slice(folder.length) || "/";
  return isLanguage(folder.slice(1)) && AFTER_LANGUAGE.test(rest) ? path : rest;
}

interface NamedPage {
  kind: PageKind;
  /** Null when the address names no language. */
  locale: string | null;
  code: string;
}

/**
 * The page that an address names by its ID, whatever words come before it. It reads the addresses of
 * Dinghy and Crisp, Intercom and Zendesk.
 */
export function pageNamedBy(path: string): NamedPage | null {
  const kindOf = (word: string | undefined): PageKind =>
    word === "article" || word === "articles" ? "article" : "category";
  const own = /^\/([a-z0-9-]+)\/(article|category)\/(?:[^/]*-)?([a-z0-9]+)\/?$/i.exec(path);
  if (own?.[1] !== undefined && own[3] !== undefined) {
    return { kind: kindOf(own[2]), locale: own[1].toLowerCase(), code: own[3].toLowerCase() };
  }
  const zendesk =
    /^\/hc(?:\/([a-z0-9-]+))?\/(articles|sections|categories)\/(\d+)(?:-[^/]*)?\/?$/i.exec(path);
  if (zendesk?.[3] !== undefined) {
    return {
      kind: kindOf(zendesk[2]),
      locale: zendesk[1]?.toLowerCase() ?? null,
      code: zendesk[3],
    };
  }
  const intercom =
    /^(?:\/[^/]+)??(?:\/([a-z]{2,3}(?:-[a-z0-9]+)?))?\/(articles|collections)\/(\d+)(?:-[^/]*)?\/?$/i.exec(
      path,
    );
  if (intercom?.[3] !== undefined) {
    return {
      kind: kindOf(intercom[2]),
      locale: intercom[1]?.toLowerCase() ?? null,
      code: intercom[3],
    };
  }
  return null;
}

/** The team's own domain for the help center, such as `help.acme.com`. */
export const Hostname = z
  .string()
  .trim()
  .toLowerCase()
  .transform((text) => text.replace(/^https?:\/\//, "").replace(/\/.*$/, ""))
  .pipe(
    z
      .string()
      .max(253)
      .regex(/^(?=.{4,})(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/),
  );

/** A folder of the team's own site that forwards to the help center, with no slash at its end. */
export const FolderUrl = z
  .url({ protocol: /^https$/ })
  .max(500)
  .transform((text) => {
    const { origin, pathname } = new URL(text);
    return `${origin}${pathname.replace(/\/+$/, "")}`;
  })
  .refine((text) => new URL(text).pathname !== "/");

const NAMES = new Map<string, string>();
/** A language's own name, such as "Français". */
export function localeName(locale: string): string {
  const known = NAMES.get(locale);
  if (known !== undefined) return known;
  let name = locale;
  try {
    name = new Intl.DisplayNames([locale], { type: "language" }).of(locale) ?? locale;
    name = name.slice(0, 1).toLocaleUpperCase(locale) + name.slice(1);
  } catch {
    // Not a language that this Node knows, so its code shows.
  }
  NAMES.set(locale, name);
  return name;
}

/** A language as HTML and search engines write it, such as `pt-BR`. */
export function languageTag(locale: string): string {
  try {
    return Intl.getCanonicalLocales(locale)[0] ?? locale;
  } catch {
    return locale;
  }
}

const RIGHT_TO_LEFT = new Set(["ar", "he", "fa", "ur", "ps", "yi", "dv", "ckb"]);
export const directionOf = (locale: string) =>
  RIGHT_TO_LEFT.has(locale.split("-")[0] ?? "") ? "rtl" : "ltr";

/** A host that belongs to a help desk tool, and not to the team. */
export const isToolHost = (hostname: string): boolean =>
  /(?:^|\.)(?:crisp\.help|intercom\.help|zendesk\.com)$/i.test(hostname);

/** Where Intercom keeps files. The path names the file, and the rest changes with each read. */
const FILE_HOST = /(?:^|\.)intercomcdn\.(?:com|eu)$/;
const SIGNATURE = /^(?:x-amz-)?signature$/i;
/** The parts that come with a signature. The others may name the file. */
const SIGNED_PART = /^(?:expires|signature|policy|key-pair-id|awsaccesskeyid|x-amz-.*)$/i;
/** The address of a file without its signature, which changes with each read. */
export function unsigned(url: string): string {
  if (!URL.canParse(url)) return url;
  const address = new URL(url);
  if (FILE_HOST.test(address.hostname)) address.search = "";
  const names = [...address.searchParams.keys()];
  if (names.some((name) => SIGNATURE.test(name))) {
    for (const name of names) if (SIGNED_PART.test(name)) address.searchParams.delete(name);
  }
  return address.href;
}
