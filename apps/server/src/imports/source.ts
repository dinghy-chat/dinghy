import type { z } from "@hono/zod-openapi";
import type { ImportedSide } from "../db/schema.ts";
import type { ImportKind, SkipReason, SourceCursor } from "./types.ts";

/**
 * A message page holds at most this many messages, so one write stays short. An adapter splits a
 * longer thread across pages with its cursor.
 */
export const PAGE_MESSAGES_MAX = 100;

/** A contact's app user ID that the tool does not report on this record, such as a Freshdesk ticket's requester. */
export const UNKNOWN = Symbol("unknown");

/** A file a message holds in the tool. The worker downloads it; an adapter never does. */
export interface ImportedFileRef {
  /** Unique in the tool's account. Include the message's ID where the tool's are local to it. */
  sourceId: string;
  name: string;
  url: string;
}

/** What a help article and a category share. */
interface HelpEntry {
  sourceId: string;
  /** The same for each translation. */
  groupSourceId: string;
  /** The other translations, for a tool whose `groupSourceId` changes when a page gets one more. */
  translationSourceIds?: string[];
  locale: string;
  description: string;
  position: number;
  /** The page's address in the old help center, with no domain, or null when it had none. */
  path: string | null;
  /** The ID in that address, so an address with other words around it still finds the page. */
  code: string | null;
}

/**
 * One thing an adapter read, in a shape that knows no tool. The writer turns each into archive rows
 * or settings. A message's conversation, and a conversation's contact, come in the same page or an
 * earlier one. A `sourceId` is unique in the tool's account, and includes its parent's ID where the
 * tool's IDs are local to a conversation.
 */
export type Imported =
  | {
      kind: "contact";
      sourceId: string;
      email: string | null;
      name: string | null;
      /**
       * The team's own user ID for this person, kept only if the team confirms the IDs. Null clears a
       * stored one, and UNKNOWN keeps it.
       */
      appUserId: string | null | typeof UNKNOWN;
      attributes: Record<string, string>;
      createdAt: Date | null;
    }
  | {
      kind: "conversation";
      sourceId: string;
      /** The person who started it. */
      contactSourceId: string | null;
      /** The other people of a thread with several. */
      participantSourceIds: string[];
      subject: string | null;
      labels: string[];
      startedAt: Date;
      endedAt: Date | null;
    }
  | {
      kind: "message";
      sourceId: string;
      conversationSourceId: string;
      /** Its order in the source, such as a time in milliseconds. */
      position: number;
      side: ImportedSide;
      authorName: string | null;
      /** The teammate's ID in the tool, which the job's teammate map turns into a member. */
      teammateSourceId: string | null;
      /** HTML is turned into text with the inbound email's reader. */
      body: { text: string } | { html: string };
      /** False only for a type the tool documents as one the customer saw. */
      note: boolean;
      createdAt: Date;
      files: ImportedFileRef[];
    }
  /** A message whose content the tool removed, such as a redacted Intercom part. */
  | { kind: "removedMessage"; sourceId: string }
  | { kind: "removedFile"; sourceId: string }
  | { kind: "label"; name: string }
  | { kind: "savedReply"; shortcut: string; text: string }
  | {
      kind: "businessHours";
      timeZone: string;
      week: Record<"mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun", [string, string][]>;
    }
  /** The help center itself. It comes before its categories and articles. */
  | {
      kind: "helpCenter";
      name: string;
      defaultLocale: string;
      /** Where readers find it, with no slash at its end, such as https://help.acme.com. */
      url: string;
      /** The address is the tool's, such as acme.crisp.help, and not the team's own domain. */
      isToolAddress: boolean;
      isIndexed: boolean;
    }
  /** A category, or a section of one. It comes before its articles and its sections. */
  | (HelpEntry & { kind: "helpCategory"; name: string; parentSourceId: string | null })
  | (HelpEntry & {
      kind: "helpArticle";
      title: string;
      /** Markdown, as article-markdown.ts reads it, with images at their old addresses. */
      body: string;
      categorySourceId: string | null;
      isPublished: boolean;
      /** Not everyone can read it there, or the tool does not say, so it must not go public here. */
      isRestricted: boolean;
      updatedAt: Date | null;
    })
  /** An old address, and the path or the page of another site that it forwards to. */
  | { kind: "helpRedirect"; path: string; target: string }
  /** A page of the old help center that is no article, such as its home page. */
  | { kind: "helpPage"; path: string; title: string }
  /** Something the adapter read but cannot bring, which the summary lists. */
  | { kind: "skipped"; name: string; reason: SkipReason };

/** An old teammate, whom the start matches to a member by email. */
export interface Teammate {
  sourceId: string;
  name: string;
  email: string | null;
}

/** What Check shows before anything starts. Counts are estimates from a sample, or null. */
export interface Preview {
  counts: Partial<Record<ImportKind, number | null>>;
  /** Up to 3 user IDs from the tool, for the team to say whether they are its app's. */
  sampleAppUserIds: string[];
  teammates: Teammate[];
  /** The tool's public help center, when it has one that the key can read. */
  helpCenter?: {
    url: string;
    isToolAddress: boolean;
    /** Readers need a password or an account there, so its articles come in as drafts. */
    isRestricted: boolean;
  };
}

export interface SourcePage {
  items: Imported[];
  /** Null after the last page. */
  next: SourceCursor | null;
}

/** The only way an adapter reaches the network. See http.ts for its rules. */
export interface ImportHttp {
  /** A GET to the tool's API, or a POST of `body` as JSON, with the credential, as parsed JSON. */
  json(url: string, body?: unknown): Promise<unknown>;
  /** A GET of a public page, with no credential, and the address it ended at. */
  page(url: string): Promise<{ url: string; text: string }>;
}

/** A POST of a form, for a tool whose key must first be traded for a token. */
export interface TokenHttp {
  /** Sends `fields` to `url` over https, with no credential, and answers the parsed JSON. */
  form(url: string, fields: Record<string, string>): Promise<unknown>;
}

/** Where the credential goes, and how. Only this origin, over https, ever gets the headers. */
export interface SourceApi {
  origin: string;
  headers: Record<string, string>;
}

/**
 * A tool that Dinghy imports from. An adapter knows nothing of the database, and the writer knows
 * nothing of tools. Register a new one in `sources.ts`, with its texts in the operator app.
 */
export interface ImportSource<Credential> {
  /** Checks the credential a team sends. The parsed value is sealed until the job ends. */
  credential: z.ZodType<Credential>;
  /** The account in the tool, such as Crisp's website ID, which scopes every source ID. */
  account(credential: Credential): string;
  /**
   * The tool's API, or null for a file, which needs no network. A tool whose key is traded for a
   * token does that here, once per page, with `http`.
   */
  api(credential: Credential, http: TokenHttp): SourceApi | null | Promise<SourceApi | null>;
  /** Reads a sample to confirm access. Throws SourceError when the tool refuses. */
  check(credential: Credential, http: ImportHttp): Promise<Preview>;
  /**
   * Reads the page at `cursor`, null for the first. It reads only the kinds in `bring`, and holds
   * at most PAGE_MESSAGES_MAX messages. A rate limit throws RetryLater, through `http`.
   */
  page(input: {
    cursor: SourceCursor | null;
    credential: Credential;
    bring: ReadonlySet<ImportKind>;
    http: ImportHttp;
  }): Promise<SourcePage>;
}

/** The tool refused or failed. Its message is shown to the team as the tool wrote it. */
export class SourceError extends Error {
  readonly status: number | undefined;
  constructor(message: string, status?: number) {
    super(message);
    this.status = status;
  }
}

/** The tool asked to wait, with a 429 or a Retry-After. The page is tried again then. */
export class RetryLater extends Error {
  readonly at: Date;
  constructor(at: Date) {
    super("The tool asked to wait");
    this.at = at;
  }
}
