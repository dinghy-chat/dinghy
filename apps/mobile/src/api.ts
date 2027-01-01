import { fetch } from "expo/fetch";
import type { components } from "../../../packages/sdk/src/openapi.ts";
import { retryAfterMs } from "../../../packages/widget/src/stream.ts";
import type { ReportGroup, SenderAddress, WorkspaceApi } from "../../operator/src/api.ts";
import { type InboxPage, type ListPosition, listQuery } from "../../operator/src/inbox-pages.ts";
import { type LinkPreview, sentPreview } from "../../operator/src/link-preview.ts";
import { type ForwardPosition, readMessageChanges } from "../../operator/src/message-history.ts";
import { t } from "../../operator/src/text.ts";
import type { InboxScope } from "./inbox-groups";
import type {
  AlertChange,
  AlertSettings,
  BulkAction,
  Conversation,
  FileUpload,
  FoundConversation,
  HelpArticle,
  Label,
  LabelColor,
  Me,
  Member,
  Message,
  OlderPage,
  PhotoUpload,
  PushProvider,
  SavedReply,
  Session,
  Snooze,
  SuggestedReply,
  Thread,
  ThreadUpdate,
} from "./types";
import { workspaceUrl } from "./workspace-links";

type PendingInvite = components["schemas"]["PendingInvite"];
type UsageReports = Awaited<ReturnType<WorkspaceApi["setTelemetry"]>>;

export const INBOX_PAGE_SIZE = 100;
const REQUEST_TIMEOUT_MS = 30_000;
const UPLOAD_TIMEOUT_MS = 5 * 60_000;
export const MAX_PROFILE_IMAGE_BYTES = 2 * 1024 * 1024;
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_FILE_BYTES = 10 * 1024 * 1024;

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | null,
    message: string,
    /** How long the server asks a refused stream to wait. */
    readonly retryMs?: number,
  ) {
    super(message);
  }
}

export class ConnectionError extends Error {
  constructor(cause: unknown) {
    super(t("mobileConnectionHelp"), { cause });
  }
}

/** The server cannot read a conversation backwards, so its history has to load again. */
export class NoOlderPagesError extends Error {}

function normalizeOrigin(value: string): string {
  const withScheme = /^https?:\/\//i.test(value.trim()) ? value.trim() : `https://${value.trim()}`;
  const parsed = new URL(withScheme);
  const configured = process.env.EXPO_PUBLIC_DINGHY_ORIGIN;
  const developmentLoopback =
    (__DEV__ || (!!configured && parsed.origin === new URL(configured).origin)) &&
    ["localhost", "127.0.0.1", "10.0.2.2"].includes(parsed.hostname) &&
    parsed.protocol === "http:";
  if (parsed.protocol !== "https:" && !developmentLoopback) {
    throw new Error(t("mobileUseHttpsAddress"));
  }
  return parsed.origin;
}

export { normalizeOrigin };

// Goes up with each thing the phone learns about the operator's workspaces, whichever is open.
let workspacesVersion = 0;

/**
 * An alert came from a workspace, so the operator is in it. An account asked for before that may
 * miss the workspace, and must not clear a reply to the alert.
 */
export function outdateAccounts() {
  workspacesVersion += 1;
}

export class DinghyApi {
  constructor(
    private readonly auth: Session,
    /** Hears of each account the server sends, also when the screen that asked is gone. */
    private readonly onAccount?: (account: Me) => void,
  ) {}

  /** The headers of every request: the session goes in a cookie that no other code reads. */
  private headers() {
    return { Cookie: this.auth.session, Origin: this.auth.origin };
  }

  private async call<T>(
    path: string,
    init: RequestInit = {},
    timeoutMs = REQUEST_TIMEOUT_MS,
  ): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(`${this.auth.origin}${path}`, {
        ...init,
        credentials: "omit",
        redirect: "error",
        signal: controller.signal,
        headers: {
          Accept: "application/json",
          ...this.headers(),
          ...(init.body === undefined ? {} : { "Content-Type": "application/json" }),
          ...(init.headers ?? {}),
        },
      }).catch((failure: unknown) => {
        throw new ConnectionError(failure);
      });
      if (!response.ok) {
        const answer = (await response.json().catch(() => null)) as {
          error?: { code?: unknown; message?: unknown };
        } | null;
        const code = typeof answer?.error?.code === "string" ? answer.error.code : null;
        const detail =
          typeof answer?.error?.message === "string"
            ? answer.error.message
            : t("mobileServerStatus", { status: response.status });
        throw new ApiError(response.status, code, detail);
      }
      return (await response.json().catch((failure: unknown) => {
        if (failure instanceof SyntaxError) throw failure;
        throw new ConnectionError(failure);
      })) as T;
    } finally {
      clearTimeout(timer);
    }
  }

  private workspace(path: string): string {
    return `/v1/operator/workspaces/${this.auth.workspace.id}${path}`;
  }

  private pictureUrl(value: string | null | undefined): string | null {
    if (!value) return null;
    try {
      const url = new URL(value, this.auth.origin);
      return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
    } catch {
      return null;
    }
  }

  /**
   * The operator's account. The app deletes what it keeps of a workspace that this does not name,
   * so an answer that went out of date on the way is asked for again.
   */
  async me(timeoutMs?: number): Promise<Me> {
    const askedAt = workspacesVersion;
    const { twoFactor, ...account } = await this.call<Me & { twoFactor?: string }>(
      "/v1/operator/me",
      {},
      timeoutMs,
    );
    // The account turned two-step sign-in on elsewhere. The server names no workspace until this
    // session passes the second step, which only a new sign-in here can do.
    if (twoFactor === "required") {
      throw new ApiError(401, "two_factor_required", t("mobileServerStatus", { status: 401 }));
    }
    if (workspacesVersion !== askedAt) return this.me(timeoutMs);
    workspacesVersion += 1;
    this.onAccount?.(account);
    return {
      ...account,
      pictureUrl: this.pictureUrl(account.pictureUrl),
      workspaces: account.workspaces.map((workspace) => ({
        ...workspace,
        logoUrl: this.pictureUrl(workspace.logoUrl),
      })),
    };
  }

  /** In each of the operator's workspaces, the open conversations that wait for a reply. */
  async waitingByWorkspace(): Promise<Record<string, number>> {
    const { workspaces } = await this.call<{
      workspaces: { workspaceId: string; waiting: number }[];
    }>("/v1/operator/waiting");
    return Object.fromEntries(workspaces.map((one) => [one.workspaceId, one.waiting]));
  }

  cancelRemoval(): Promise<{ ok: true }> {
    return this.call("/v1/operator/two-factor/removal/cancel", { method: "POST", body: "{}" });
  }

  resumeBots(): Promise<{ paused: boolean }> {
    return this.call(this.workspace("/bots-paused"), {
      method: "PUT",
      body: JSON.stringify({ paused: false }),
    });
  }

  /** Puts a contact detail first for the whole team, or back among the others. */
  pinDetail(name: string, pinned: boolean): Promise<{ pinnedDetails: string[] }> {
    return this.call(this.workspace("/pinned-details"), {
      method: "PUT",
      body: JSON.stringify({ name, pinned }),
    });
  }

  updateName(name: string): Promise<unknown> {
    return this.call("/v1/auth/update-user", { method: "POST", body: JSON.stringify({ name }) });
  }

  async updatePicture(photo: PhotoUpload): Promise<{ pictureUrl: string | null }> {
    const local = await fetch(photo.uri);
    if (!local.ok) throw new Error(t("mobilePhotoReadFailed"));
    const body = await local.arrayBuffer();
    if (body.byteLength > MAX_PROFILE_IMAGE_BYTES) throw new Error(t("pictureTooLarge"));
    const result = await this.call<{ pictureUrl: string }>(
      "/v1/operator/me/picture",
      { method: "PUT", headers: { "Content-Type": photo.mimeType }, body },
      UPLOAD_TIMEOUT_MS,
    );
    return { pictureUrl: new URL(result.pictureUrl, this.auth.origin).href };
  }

  removePicture(): Promise<{ pictureUrl: null }> {
    return this.call("/v1/operator/me/picture", { method: "DELETE" });
  }

  setAway(away: boolean): Promise<{ away: boolean }> {
    return this.call("/v1/operator/me/status", {
      method: "PUT",
      body: JSON.stringify({ away }),
    });
  }

  /**
   * Deletes the account at once, or emails a link that does it. The operator types `email` to
   * confirm. With no mail server, the server deletes only when it is the account's.
   */
  deleteAccount(email: string): Promise<{ deleted: boolean }> {
    return this.call("/v1/operator/account/delete", {
      method: "POST",
      body: JSON.stringify({ email }),
    });
  }

  signOut(): Promise<unknown> {
    return this.call("/v1/auth/sign-out", { method: "POST", body: "{}" });
  }

  private withVisitorPicture(conversation: Conversation): Conversation {
    const visitor = conversation.visitor;
    const path = visitor.attributes?.avatarPath;
    // Signed visitor attributes can point to a public portrait on this instance.
    const portrait =
      visitor.pictureUrl ??
      (typeof path === "string" && /^\/v1\/pictures\/[a-zA-Z0-9-]+$/.test(path) ? path : null);
    if (!portrait) return conversation;
    try {
      const pictureUrl = new URL(portrait, this.auth.origin).href;
      return { ...conversation, visitor: { ...visitor, pictureUrl } };
    } catch {
      return conversation;
    }
  }

  /** Open and closed conversations by the visitor's details or a message's text, at most 50. */
  async searchConversations(query: string): Promise<FoundConversation[]> {
    const { conversations } = await this.call<{ conversations: FoundConversation[] }>(
      this.workspace(`/conversations/search?${new URLSearchParams({ q: query })}`),
    );
    return conversations.map((item) => ({
      ...this.withVisitorPicture(item),
      matchCount: item.matchCount,
    }));
  }

  liveVisitorCount(): Promise<{ count: number | null }> {
    return this.call(this.workspace("/visitors/live/count"));
  }

  async conversations(
    position: ListPosition = { changesAfter: "0" },
    scope: InboxScope = "all",
  ): Promise<InboxPage<Conversation>> {
    const query = listQuery(INBOX_PAGE_SIZE, position);
    query.set("status", scope === "closed" ? "closed" : "open");
    if (scope === "wait") query.set("sort", "wait");
    if (scope === "mine") query.set("assignee", "me");
    if (scope === "unassigned") query.set("assignee", "none");
    const page = await this.call<InboxPage<Conversation>>(
      this.workspace(`/conversations?${query}`),
    );
    // A server before 0.88 ignores sort=wait. Its activity cursor belongs to a different order.
    if (scope === "wait" && page.conversations.some((row) => row.queueAt === undefined)) {
      throw new Error(t("mobileWaitUnsupported"));
    }
    return {
      ...page,
      conversations: page.conversations.map((item) => this.withVisitorPicture(item)),
    };
  }

  private async messagePage(
    conversationId: string,
    position: ForwardPosition | { before: string },
  ): Promise<Thread> {
    const page = await this.call<Thread>(
      this.workspace(`/conversations/${conversationId}/messages?${new URLSearchParams(position)}`),
    );
    return { ...page, conversation: this.withVisitorPicture(page.conversation) };
  }

  /** A conversation's newest page or, with the cursor of an earlier load, what changed since. */
  async thread(conversationId: string, cursor?: string): Promise<ThreadUpdate> {
    const refreshedAt = Date.now();
    if (cursor === undefined) {
      const newest = await this.messagePage(conversationId, { before: "end" });
      if (newest.sync || !newest.hasMore) return { ...newest, refreshedAt, startsOver: true };
      // An older server may have ignored `before` and sent the first page, so read them all.
    }
    const messages: Message[] = [];
    let startsOver = false;
    const page = await readMessageChanges(
      cursor ?? "0",
      (position) => this.messagePage(conversationId, position),
      (part, reset) => {
        if (reset) {
          startsOver = true;
          messages.length = 0;
        }
        messages.push(...part.messages);
      },
    );
    return { ...page, refreshedAt, messages, startsOver };
  }

  /** The messages just before a position: some pages of them, or as many as reach `until`. */
  async olderMessages(
    conversationId: string,
    before: string,
    { pages = 1, until = "0" }: { pages?: number; until?: string } = {},
  ): Promise<OlderPage> {
    let messages: Message[] = [];
    let position = before;
    for (let read = 1; ; read += 1) {
      const page = await this.messagePage(conversationId, { before: position });
      const last = page.messages.at(-1);
      if (last ? BigInt(last.seq) >= BigInt(position) : page.hasMore) throw new NoOlderPagesError();
      messages = [...page.messages, ...messages];
      position = page.messages[0]?.seq ?? position;
      if (!page.hasMore || read >= pages || BigInt(position) <= BigInt(until)) {
        return { messages, hasMore: page.hasMore };
      }
    }
  }

  reply(
    conversationId: string,
    clientId: string,
    body: string,
    replyToMessageId?: string,
    preview?: LinkPreview,
  ): Promise<Message> {
    return this.call(this.workspace(`/conversations/${conversationId}/messages`), {
      method: "POST",
      body: JSON.stringify({
        clientId,
        body,
        replyToMessageId,
        note: false,
        mentions: [],
        linkPreview: preview && sentPreview(preview),
      }),
    });
  }

  /** The card of a link in a reply, or null when its page has none. */
  async linkPreview(conversationId: string, url: string): Promise<LinkPreview | null> {
    const answer = await this.call<{ preview: LinkPreview | null }>(
      this.workspace(`/conversations/${conversationId}/link-preview`),
      { method: "POST", body: JSON.stringify({ url }) },
    );
    return answer.preview;
  }

  async upload(
    conversationId: string,
    clientId: string,
    file: FileUpload,
    replyToMessageId?: string,
  ): Promise<Message> {
    const local = await fetch(file.uri);
    if (!local.ok)
      throw new Error(
        t(file.name === undefined ? "mobilePhotoReadFailed" : "mobileFileReadFailed"),
      );
    const body = await local.arrayBuffer();
    if (file.name === undefined && body.byteLength > MAX_IMAGE_BYTES)
      throw new Error(t("imageTooLarge"));
    if (body.byteLength > MAX_FILE_BYTES) throw new Error(t("fileTooLarge"));
    return this.call(
      this.workspace(
        `/conversations/${conversationId}/uploads?${new URLSearchParams({
          clientId,
          ...(file.name === undefined ? {} : { filename: file.name }),
          ...(replyToMessageId === undefined ? {} : { replyToMessageId }),
        })}`,
      ),
      { method: "POST", headers: { "Content-Type": file.mimeType }, body },
      UPLOAD_TIMEOUT_MS,
    );
  }

  note(
    conversationId: string,
    clientId: string,
    body: string,
    mentions: string[],
  ): Promise<Message> {
    return this.call(this.workspace(`/conversations/${conversationId}/messages`), {
      method: "POST",
      body: JSON.stringify({ clientId, body, note: true, mentions }),
    });
  }

  /** The suggested replies that wait in a conversation, oldest first as the thread reads. */
  async drafts(conversationId: string): Promise<SuggestedReply[]> {
    const { drafts } = await this.call<{ drafts: SuggestedReply[] }>(
      this.workspace(`/conversations/${conversationId}/drafts`),
    );
    return drafts.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  private draft<T>(conversationId: string, draftId: string, path: string, body: object = {}) {
    return this.call<T>(
      this.workspace(`/conversations/${conversationId}/drafts/${draftId}/${path}`),
      { method: "POST", body: JSON.stringify(body) },
    );
  }

  /** Sends a draft as this operator's reply, with `body` in place of its text when edited. */
  sendDraft(conversationId: string, draftId: string, body?: string): Promise<Message> {
    return this.draft(conversationId, draftId, "send", { body });
  }

  discardDraft(conversationId: string, draftId: string): Promise<{ ok: true }> {
    return this.draft(conversationId, draftId, "discard");
  }

  /** Asks the bot that wrote a draft for a new one. `clientId` makes a retry safe. */
  askToChange(
    conversationId: string,
    draftId: string,
    clientId: string,
    instruction: string,
  ): Promise<unknown> {
    return this.draft(conversationId, draftId, "change-requests", { clientId, instruction });
  }

  cancelChangeRequest(
    conversationId: string,
    draftId: string,
    changeRequestId: string,
  ): Promise<unknown> {
    return this.draft(conversationId, draftId, `change-requests/${changeRequestId}/cancel`);
  }

  editMessage(
    conversationId: string,
    messageId: string,
    body: string,
    mentions: string[] = [],
  ): Promise<Message> {
    return this.call(this.workspace(`/conversations/${conversationId}/messages/${messageId}`), {
      method: "PATCH",
      body: JSON.stringify({ body, mentions }),
    });
  }

  deleteMessage(conversationId: string, messageId: string): Promise<{ ok: true }> {
    return this.call(this.workspace(`/conversations/${conversationId}/messages/${messageId}`), {
      method: "DELETE",
    });
  }

  messageReceipt(
    conversationId: string,
    messageId: string,
  ): Promise<components["schemas"]["MessageReceipt"]> {
    return this.call(
      this.workspace(`/conversations/${conversationId}/messages/${messageId}/receipt`),
    );
  }

  retryEmail(conversationId: string, messageId: string): Promise<{ ok: true }> {
    return this.call(
      this.workspace(`/conversations/${conversationId}/messages/${messageId}/email-retry`),
      { method: "POST" },
    );
  }

  conversationLink(conversationId: string): string {
    const url = new URL("/", this.auth.origin);
    url.searchParams.set("workspace", this.auth.workspace.id);
    url.searchParams.set("conversation", conversationId);
    return url.href;
  }

  savedReplies(): Promise<{ savedReplies: SavedReply[] }> {
    return this.call(this.workspace("/saved-replies"));
  }

  addSavedReply(reply: { shortcut: string; body: string }): Promise<SavedReply> {
    return this.call(this.workspace("/saved-replies"), {
      method: "POST",
      body: JSON.stringify(reply),
    });
  }

  changeSavedReply(id: string, change: { shortcut: string; body: string }): Promise<SavedReply> {
    return this.call(this.workspace(`/saved-replies/${id}`), {
      method: "PATCH",
      body: JSON.stringify(change),
    });
  }

  deleteSavedReply(id: string): Promise<{ ok: true }> {
    return this.call(this.workspace(`/saved-replies/${id}`), { method: "DELETE" });
  }

  /** The help articles with a public page. An older server has no pages, or no articles at all. */
  async articles(): Promise<HelpArticle[]> {
    try {
      const { articles } = await this.call<{
        articles: (Omit<HelpArticle, "url"> & { url?: string | null })[];
      }>(this.workspace("/articles"));
      return articles.flatMap(({ id, title, locale, url }) =>
        url ? [{ id, title, locale, url }] : [],
      );
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 404) return [];
      throw failure;
    }
  }

  /** Starts a help article that no visitor sees until someone publishes it. */
  addArticleDraft(title: string, body: string): Promise<unknown> {
    return this.call(this.workspace("/articles"), {
      method: "POST",
      body: JSON.stringify({ title, body, isPublished: false }),
    });
  }

  changeContact(
    visitorId: string,
    change: { note?: string | null; name?: string | null; email?: string | null },
  ): Promise<components["schemas"]["ContactDetail"]> {
    return this.call(this.workspace(`/contacts/${encodeURIComponent(visitorId)}`), {
      method: "PATCH",
      body: JSON.stringify(change),
    });
  }

  /** Blocks or unblocks a visitor. A block goes through one of their conversations. */
  setBlocked(conversationId: string, blocked: boolean): Promise<{ ok: true }> {
    return this.call(
      this.workspace(`/conversations/${encodeURIComponent(conversationId)}/block`),
      blocked ? { method: "POST", body: "{}" } : { method: "DELETE" },
    );
  }

  contact(visitorId: string): Promise<components["schemas"]["ContactDetail"]> {
    return this.call(this.workspace(`/contacts/${encodeURIComponent(visitorId)}`));
  }

  contacts(query: {
    q: string;
    sort: "lastSeen" | "firstSeen";
    before: string | null;
    hasChatted: boolean;
  }): Promise<{ contacts: components["schemas"]["Contact"][]; next: string | null }> {
    const search = new URLSearchParams({ sort: query.sort, hasChatted: String(query.hasChatted) });
    if (query.q.trim()) search.set("q", query.q.trim());
    if (query.before !== null) search.set("before", query.before);
    return this.call(this.workspace(`/contacts?${search}`));
  }

  importedContacts(
    q: string,
    before: string | null,
  ): Promise<{ contacts: components["schemas"]["ImportedContact"][]; next: string | null }> {
    const search = new URLSearchParams();
    if (q.trim()) search.set("q", q.trim());
    if (before !== null) search.set("before", before);
    return this.call(this.workspace(`/imported-contacts?${search}`));
  }

  importedContactLink(id: string) {
    return workspaceUrl(
      this.auth.origin,
      this.auth.workspace.id,
      `/contacts/imported-${encodeURIComponent(id)}`,
    );
  }

  liveVisitors(): Promise<{ visitors: components["schemas"]["LiveVisitor"][] | null }> {
    return this.call(this.workspace("/visitors/live"));
  }

  markRead(conversationId: string, seq: string): Promise<{ ok: true }> {
    return this.call(this.workspace(`/conversations/${conversationId}/read`), {
      method: "POST",
      body: JSON.stringify({ seq }),
    });
  }

  analytics(days: 7 | 30 | 90, timeZone: string): Promise<components["schemas"]["Analytics"]> {
    const query = new URLSearchParams({ days: String(days), tz: timeZone });
    return this.call(this.workspace(`/analytics?${query}`));
  }

  visitorStats(
    days: 7 | 30 | 90,
    timeZone: string,
  ): Promise<components["schemas"]["VisitorStats"]> {
    const query = new URLSearchParams({ days: String(days), tz: timeZone });
    return this.call(this.workspace(`/visitors/stats?${query}`));
  }

  reportConversations(
    {
      days,
      timeZone,
      asOf,
    }: Pick<components["schemas"]["Analytics"], "days" | "timeZone" | "asOf">,
    group: ReportGroup,
    offset: number,
  ): ReturnType<WorkspaceApi["reportConversations"]> {
    const query = new URLSearchParams({
      group,
      days: String(days),
      tz: timeZone,
      asOf,
      offset: String(offset),
    });
    return this.call(this.workspace(`/analytics/conversations?${query}`));
  }

  setStatus(conversationId: string, status: "open" | "closed"): Promise<{ ok: true }> {
    return this.call(this.workspace(`/conversations/${conversationId}`), {
      method: "PATCH",
      body: JSON.stringify({ status }),
    });
  }

  assign(conversationId: string, operatorId: string | null): Promise<{ ok: true }> {
    return this.call(this.workspace(`/conversations/${conversationId}/assignee`), {
      method: "PUT",
      body: JSON.stringify({ operatorId }),
    });
  }

  /** Lets bots that send directly answer this conversation again. */
  giveBack(conversationId: string): Promise<{ ok: true }> {
    return this.call(this.workspace(`/conversations/${conversationId}/give-back`), {
      method: "POST",
      body: "{}",
    });
  }

  /** Snoozes an open conversation, or ends its snooze with null. */
  setSnooze(conversationId: string, snooze: Snooze | null): Promise<{ ok: true }> {
    return this.call(this.workspace(`/conversations/${conversationId}`), {
      method: "PATCH",
      body: JSON.stringify({ snooze }),
    });
  }

  setLabel(conversationId: string, labelId: string, added: boolean): Promise<{ ok: true }> {
    return this.call(this.workspace(`/conversations/${conversationId}/labels/${labelId}`), {
      method: added ? "PUT" : "DELETE",
    });
  }

  bulk(
    conversationIds: string[],
    change: BulkAction,
  ): Promise<{ results: { conversationId: string; result: "ok" | "not_found" | "unchanged" }[] }> {
    return this.call(this.workspace("/conversations/bulk"), {
      method: "POST",
      body: JSON.stringify({ ...change, conversationIds }),
    });
  }

  sendTranscript(conversationId: string): Promise<{ ok: true }> {
    return this.call(this.workspace(`/conversations/${conversationId}/transcript`), {
      method: "POST",
    });
  }

  deleteConversation(conversationId: string): Promise<{ ok: true }> {
    return this.call(this.workspace(`/conversations/${conversationId}`), { method: "DELETE" });
  }

  /** Writes to a contact outside a chat. Their answer starts a conversation. */
  sendOutbound(visitorId: string, clientId: string, body: string): Promise<unknown> {
    return this.call(this.workspace("/outbound-messages"), {
      method: "POST",
      body: JSON.stringify({ clientId, visitor: { id: visitorId }, body }),
    });
  }

  /** Marks the operator online here, and says who has which conversation open. */
  beat(
    viewing: string | null,
    left: string | null,
  ): Promise<{ viewers: Record<string, string[]> }> {
    return this.call(this.workspace("/presence"), {
      method: "PUT",
      body: JSON.stringify({ viewing, left, hidden: false }),
    });
  }

  /** Ends the operator's mark on the conversation. A sign-out also ends their online mark. */
  leave(conversationId: string | null, signingOut: boolean): Promise<{ ok: true }> {
    return this.call(this.workspace("/presence/leave"), {
      method: "POST",
      body: JSON.stringify({ conversationId, signingOut }),
    });
  }

  /** Opens the workspace's change feed after a cursor, or from now on. It stays open. */
  async stream(after: string | null, signal: AbortSignal) {
    const query = after === null ? "" : `?after=${encodeURIComponent(after)}`;
    const response = await fetch(`${this.auth.origin}${this.workspace(`/stream${query}`)}`, {
      credentials: "omit",
      redirect: "error",
      signal,
      headers: { Accept: "text/event-stream", ...this.headers() },
    });
    if (!response.ok) {
      throw new ApiError(
        response.status,
        null,
        t("mobileServerStatus", { status: response.status }),
        response.status === 429 ? retryAfterMs(response.headers.get("retry-after")) : undefined,
      );
    }
    return response;
  }

  async members(): Promise<{ members: Member[] }> {
    const team = await this.call<{ members: Member[] }>(this.workspace("/members"));
    return {
      members: team.members.map((member) => ({
        ...member,
        pictureUrl: this.pictureUrl(member.pictureUrl),
      })),
    };
  }

  renameWorkspace(name: string): Promise<{ name: string }> {
    return this.call(this.workspace(""), {
      method: "PATCH",
      body: JSON.stringify({ name }),
    });
  }

  invites(): Promise<{ invites: PendingInvite[] }> {
    return this.call(this.workspace("/invites"));
  }

  async createInvite(email: string, role: PendingInvite["role"]) {
    const result = await this.call<PendingInvite & { token: string | null }>(
      this.workspace("/invites"),
      { method: "POST", body: JSON.stringify({ email, role }) },
    );
    const { token, ...invite } = result;
    const link =
      token === null
        ? null
        : new URL(`/invite?token=${encodeURIComponent(token)}`, this.auth.origin).href;
    return { invite, link };
  }

  revokeInvite(id: string): Promise<{ ok: true }> {
    return this.call(this.workspace(`/invites/${encodeURIComponent(id)}`), { method: "DELETE" });
  }

  usageReports(preview = false): Promise<UsageReports | null> {
    return this.call(this.workspace(preview ? "/telemetry?preview=true" : "/telemetry"));
  }

  setUsageReports(enabled: boolean): Promise<UsageReports> {
    return this.call(this.workspace("/telemetry"), {
      method: "POST",
      body: JSON.stringify({ enabled }),
    });
  }

  async canSetSender(): Promise<boolean> {
    const result = await this.call<SenderAddress>(this.workspace("/sender-address"));
    return result.isAvailable || result.sender !== null;
  }

  alerts(): Promise<AlertSettings> {
    return this.call(this.workspace("/alerts"));
  }

  setAlerts(change: AlertChange): Promise<AlertSettings> {
    return this.call(this.workspace("/alerts"), {
      method: "PATCH",
      body: JSON.stringify(change),
    });
  }

  labels(): Promise<{ labels: Label[] }> {
    return this.call(this.workspace("/labels"));
  }

  addLabel(input: { name: string; color: LabelColor }): Promise<Label> {
    return this.call(this.workspace("/labels"), {
      method: "POST",
      body: JSON.stringify(input),
    });
  }

  changeLabel(id: string, input: { name: string; color: LabelColor }): Promise<Label> {
    return this.call(this.workspace(`/labels/${id}`), {
      method: "PATCH",
      body: JSON.stringify(input),
    });
  }

  deleteLabel(id: string): Promise<{ ok: true }> {
    return this.call(this.workspace(`/labels/${id}`), { method: "DELETE" });
  }

  installSnippet(): Promise<components["schemas"]["InstallSnippet"]> {
    return this.call(this.workspace("/install/snippet?framework=html"));
  }

  registerPush(provider: PushProvider, token: string): Promise<{ ok: true }> {
    return this.call("/v1/operator/push-device", {
      method: "PUT",
      body: JSON.stringify({ provider, token }),
    });
  }

  unregisterPush(provider: PushProvider, token: string): Promise<{ ok: true }> {
    return this.call("/v1/operator/push-device", {
      method: "DELETE",
      body: JSON.stringify({ provider, token }),
    });
  }
}
