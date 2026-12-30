/** What a team can choose to bring from the old tool. */
export const IMPORT_KINDS = [
  "contacts",
  "conversations",
  "savedReplies",
  "labels",
  "businessHours",
  "helpCenter",
] as const;
export type ImportKind = (typeof IMPORT_KINDS)[number];

/** What an import counts as it writes, for the progress panel and the summary. */
export const COUNT_KINDS = [...IMPORT_KINDS, "messages", "files"] as const;
export type CountKind = (typeof COUNT_KINDS)[number];
export type ImportCounts = Partial<Record<CountKind, number>>;

/** Why something stayed out. The operator app has a text for each. */
export const SKIP_REASONS = [
  "shortcut_taken",
  "shortcut_invalid",
  "saved_reply_limit",
  "label_limit",
  "hours_set",
  "no_identity",
  "file_unavailable",
  "file_not_allowed",
  "storage_full",
  "too_many_files",
  "hidden_by_tool",
  "article_limit",
  "category_limit",
  "too_long",
  "empty",
  "not_public",
  "edited_here",
  "deleted_here",
  "stays_public",
  "address_taken",
  "address_unknown",
  "file_stays",
] as const;
export type SkipReason = (typeof SKIP_REASONS)[number];

/** One thing the summary lists as left out, such as a saved reply's shortcut. */
export interface Skipped {
  name: string;
  reason: SkipReason;
}

/** A source's own position, such as a page number and a message time. It must be JSON. */
export type SourceCursor = { [key: string]: string | number | boolean | null | string[] };

export interface ImportOptions {
  bring: ImportKind[];
  /** An old teammate's ID in the tool, and the member it matched by email when the import started. */
  teammates: Record<string, string>;
  /** The team said the tool's user IDs are its app's, so contacts also match by them. */
  appUserIdsConfirmed: boolean;
}

/** Where a job is. `at` is null before the first page. */
export interface ImportCursor {
  at?: SourceCursor | null;
  /** A failed or rate-limited page waits until then. */
  retryAt?: string;
  /** Failures in a row on this page. */
  failures?: number;
}

/** Why a job ended without finishing, when Dinghy rather than the tool stopped it. */
export const IMPORT_ERRORS = ["workspace_closed", "key_unreadable", "write_failed"] as const;
