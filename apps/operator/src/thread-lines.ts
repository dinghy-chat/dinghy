import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  isImage,
  newClientId,
  REFRESH_LIMIT_MS,
  REFUSED,
  refusalProblem,
} from "../../../packages/widget/src/compose.ts";
import {
  ApiError,
  type Conversation,
  type Message,
  type MessageVia,
  type Quote,
  viaOf,
  type WorkspaceApi,
} from "./api.ts";
import { type LinkCard, type LinkPreview, previewCard } from "./link-preview.ts";
import { useTabVisible } from "./live.ts";
import { useLatestLoad } from "./load.ts";
import {
  type ForwardPosition,
  fromStart,
  mergeMessages,
  readMessageChanges,
} from "./message-history.ts";
import type { Outbox } from "./outbox.ts";
import type { TextId } from "./text.ts";
import { toast } from "./toast.tsx";
import { failureText } from "./ui.tsx";

/** The words of a send, which go after its files. */
interface OutgoingText {
  body: string;
  quote: Quote | null;
  isNote: boolean;
  mentions: string[];
  preview: LinkPreview | null;
}

interface LineFields {
  id: string;
  /** Null until the server confirms it. Confirmed lines sort by this, and pending ones go last. */
  seq: bigint | null;
  body: string;
  /** A removed one leaves its type, and the line says so. */
  attachment: Message["attachment"];
  /** Held until the server confirms it, so a retry can send it again. */
  file?: File;
  /** The card a pending reply sends, held as the file is. */
  preview?: LinkPreview;
  link: LinkCard | null;
  fromVisitor: boolean;
  /** `closed` and `reopened` are status lines, and a `note` is the team's own. */
  kind: Message["kind"];
  /** When the server saved it. A pending line has none yet. */
  createdAt?: string;
  /** The operator who sent it. A pending line is this operator's own. */
  authorOperatorId: string | null;
  /** The API key that sent it, instead of an operator. */
  authorApiKeyId: string | null;
  authorName: string | null;
  status: "sent" | "sending" | "failed";
  problem?: TextId | undefined;
  recovered?: boolean;
  memoryOnly?: boolean;
  /** The message this one quotes. */
  replyTo: Quote | null;
  editedAt: string | null;
  deleted: boolean;
  /** A bot's handoff note: whom it handed the conversation to, with null for the team. */
  handoff: Message["handoff"];
  /** The members a note mentions. */
  mentions: string[];
  /** The outbound message it came from, who the visitor saw then, and a visitor's button. */
  outboundId: Message["outboundId"];
  sender: Message["sender"];
  button: Message["button"];
  rating?: Message["rating"];
}

export type Line = LineFields & MessageVia;

type Confirmed = Line & { seq: bigint };

type MessagePage = Awaited<ReturnType<WorkspaceApi["messages"]>>;
type View = Omit<MessagePage, "messages" | "hasMore"> & { version: number };
export type ThreadCache = Map<
  string,
  {
    view: View;
    lines: Confirmed[];
    more: boolean;
    fetchedAt: number;
  }
>;
const RECENT_THREADS = 5;
const RECENT_MESSAGES = 100;
// Leave time to use signed attachments before their URLs expire after 15 minutes.
const CACHE_AGE_MS = 10 * 60_000;

export type Older = "ready" | "loading" | "failed" | "done";

function confirmedLine(message: Message): Confirmed {
  return {
    id: message.id,
    seq: BigInt(message.seq),
    body: message.body ?? "",
    attachment: message.attachment,
    fromVisitor: message.fromVisitor,
    kind: message.kind,
    createdAt: message.createdAt,
    authorOperatorId: message.authorOperatorId,
    authorApiKeyId: message.authorApiKeyId,
    authorName: message.authorName,
    status: "sent",
    replyTo: message.replyTo,
    link: message.link ?? null,
    editedAt: message.editedAt,
    deleted: message.deleted,
    ...viaOf(message),
    handoff: message.handoff,
    mentions: message.mentions,
    outboundId: message.outboundId,
    sender: message.sender,
    button: message.button,
    rating: message.rating,
  };
}

/** A visitor's online state changes with no event, so views that show it read it this often. */
export const ONLINE_EVERY_MS = 30_000;

/**
 * A thread's conversation and its lines: it loads what it has not seen on each version, keeps the
 * visitor's online state fresh, and sends this operator's replies with a pending line each.
 */
export function useThreadLines({
  api,
  cache,
  conversationId,
  meId,
  outbox,
  version,
  receiptsVersion,
  onBack,
  onChanged,
  onLoaded,
}: {
  api: WorkspaceApi;
  cache: ThreadCache;
  conversationId: string;
  meId: string;
  outbox: Outbox;
  version: number;
  receiptsVersion(visitorId: string): number;
  onBack(): void;
  onChanged(): void;
  onLoaded(conversation: Conversation): void;
}) {
  const [recent] = useState(() => {
    const saved = cache.get(conversationId);
    return saved && Date.now() - saved.fetchedAt < CACHE_AGE_MS ? saved : null;
  });
  // An event while away may have deleted a message. Reconcile before showing a stale copy.
  const [view, setView] = useState(recent?.view.version === version ? recent.view : null);
  const [conversation, setConversation] = useState<Conversation | null>(view?.conversation ?? null);
  const [confirmed, setConfirmed] = useState<Confirmed[]>(recent?.lines ?? []);
  const [historyVersion, setHistoryVersion] = useState(0);
  const olderBefore = useRef(recent?.more ? (recent.lines[0]?.seq ?? null) : null);
  // A send may finish after the operator left this thread and opened a new copy of it.
  const { open } = outbox;
  useLayoutEffect(() => {
    open.current = {
      id: conversationId,
      confirm(message) {
        // A retry can confirm an old reply above the loaded window.
        if (olderBefore.current !== null && BigInt(message.seq) < olderBefore.current) return;
        // A later edit may have reached the thread before the send response.
        setConfirmed((current) =>
          current.some((line) => line.id === message.id)
            ? current
            : mergeMessages(current, [confirmedLine(message)]),
        );
      },
    };
    return () => {
      open.current = null;
    };
  }, [open, conversationId]);
  const lines = useMemo(
    () => (outbox.lines.length === 0 ? confirmed : [...confirmed, ...outbox.lines]),
    [confirmed, outbox.lines],
  );
  // Why the last load failed, shown only while nothing has loaded yet.
  const [loadFailure, setLoadFailure] = useState<TextId | null>(null);
  const [synced, setSynced] = useState(false);
  const [older, setOlder] = useState<Older>(recent?.more ? "ready" : "done");
  const lastRefresh = useRef(0);
  const fetchedAt = useRef(recent?.fetchedAt ?? Date.now());
  const changesAfter = useRef(recent?.view.sync?.cursor ?? null);
  const refreshAll = useRef(false);
  // Only edits that race an older request need saving. Otherwise the next page already has them.
  const pendingEdits = useRef<Map<string, Confirmed> | null>(null);
  const active = useRef(true);
  const nextOlder = (first: Message | undefined) => {
    olderBefore.current = first ? BigInt(first.seq) : null;
    setOlder(first ? "ready" : "done");
  };
  useLayoutEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      pendingEdits.current = null;
    };
  }, []);

  useLayoutEffect(() => {
    if (!synced || !view?.sync) return;
    cache.delete(conversationId);
    cache.set(conversationId, {
      view,
      lines: confirmed.slice(-RECENT_MESSAGES),
      more: olderBefore.current !== null || confirmed.length > RECENT_MESSAGES,
      fetchedAt: fetchedAt.current,
    });
    const first = cache.keys().next().value;
    if (cache.size > RECENT_THREADS && first !== undefined) cache.delete(first);
  }, [cache, conversationId, confirmed, view, synced]);

  const reconcile = (messages: Message[]) => {
    if (messages.length === 0) return;
    // A stream can confirm a send whose HTTP response never arrived.
    const sent = new Set(
      messages.filter((one) => one.authorOperatorId === meId).map((one) => one.clientId),
    );
    outbox.remove(sent);
  };

  const failed = (failure: unknown) => {
    if (failure instanceof ApiError && failure.status === 404) {
      cache.delete(conversationId);
      onBack();
    }
    setLoadFailure(failureText(failure, {}, "actionFailed"));
  };

  const load = useLatestLoad(async () => {
    if (!active.current) return;
    const read = async (position: ForwardPosition | { before: string }) => {
      const answer = await api.messages(conversationId, position).catch((failure) => {
        if (active.current) failed(failure);
        throw failure;
      });
      await outbox.ready.current;
      if (!active.current) throw new Error("Conversation closed");
      return answer;
    };
    const take = ({ messages, hasMore, ...page }: MessagePage, reset: boolean, newest = false) => {
      if (reset || newest) {
        pendingEdits.current = null;
        nextOlder(newest && hasMore ? messages[0] : undefined);
        fetchedAt.current = Date.now();
      }
      if (reset) {
        cache.delete(conversationId);
        setHistoryVersion((current) => current + 1);
      }
      setLoadFailure(null);
      setView({ ...page, version });
      setConversation(page.conversation);
      onLoaded(page.conversation);
      const before = olderBefore.current;
      const incoming = messages.map(confirmedLine).filter((line) => {
        if (before === null || line.seq >= before) return true;
        // Don't show an old edit above a gap in history.
        pendingEdits.current?.set(line.id, line);
        return false;
      });
      setConfirmed((current) => mergeMessages(reset ? [] : current, incoming));
      reconcile(messages);
      changesAfter.current = page.sync?.cursor ?? "0";
      setSynced(newest || !hasMore);
    };
    if (refreshAll.current) {
      refreshAll.current = false;
      changesAfter.current = fromStart(changesAfter.current ?? "0");
    }
    if (changesAfter.current === null) {
      const newest = await read({ before: "end" });
      take(newest, false, true);
      if (newest.sync || !newest.hasMore) return;
      // An older server may have ignored before and returned the first page.
    }
    await readMessageChanges(changesAfter.current ?? "0", read, take);
  });

  // Independent of the live cursor. A slow page must never queue new replies behind it.
  const loadOlder = async () => {
    const before = olderBefore.current;
    if (!active.current || before === null || pendingEdits.current !== null) return;
    const edits = new Map<string, Confirmed>();
    pendingEdits.current = edits;
    setOlder("loading");
    try {
      const page = await api.messages(conversationId, { before: before.toString() });
      if (pendingEdits.current !== edits) return;
      const last = page.messages.at(-1);
      if (last && BigInt(last.seq) >= before) {
        // An older server will reset history on the next change request. If a current
        // server answers instead, keep the page available for retry.
        setOlder("failed");
        load();
        return;
      }
      if (!last && page.hasMore) throw new Error("Missing message page");
      const previous = page.messages.map((one) => edits.get(one.id) ?? confirmedLine(one));
      setConfirmed((current) => [...previous, ...current]);
      reconcile(page.messages);
      nextOlder(page.hasMore ? page.messages[0] : undefined);
    } catch (failure) {
      if (pendingEdits.current !== edits) return;
      failed(failure);
      setOlder("failed");
    } finally {
      if (pendingEdits.current === edits) pendingEdits.current = null;
    }
  };

  const receiptsSeen = conversation === null ? 0 : receiptsVersion(conversation.visitor.id);
  // biome-ignore lint/correctness/useExhaustiveDependencies: each version asks for a load.
  useEffect(load, [load, version, receiptsSeen]);
  // A hidden tab holds no stream either, and catches up when it shows again.
  const visible = useTabVisible();
  useEffect(() => {
    if (!visible) return;
    const timer = setInterval(load, ONLINE_EVERY_MS);
    return () => clearInterval(timer);
  }, [load, visible]);

  // An image's URL expires after 15 minutes. Loading from the start gives every line a new one.
  const refreshUploads = () => {
    if (Date.now() - lastRefresh.current < REFRESH_LIMIT_MS) return;
    lastRefresh.current = Date.now();
    refreshAll.current = true;
    load();
  };

  const { mark } = outbox;
  const remove = (id: string) => outbox.remove(new Set([id]));

  /** Sends a line and says whether the server took it. */
  const deliver = async ({ id, body, file, preview, replyTo, kind, mentions }: Line) => {
    // A discard or sign-out in another tab can cancel the rest of a batch.
    if (!mark([id], "sending")) return false;
    const replyToId = replyTo?.id ?? undefined;
    try {
      const sent =
        file === undefined
          ? await api.reply(conversationId, id, body, replyToId, kind === "note", mentions, preview)
          : await api.replyUpload(conversationId, id, file, replyToId);
      remove(id);
      if (open.current?.id === conversationId) open.current.confirm(sent);
      onChanged();
      return true;
    } catch (error) {
      if (error instanceof ApiError && error.code === "off_in_demo") {
        // The demo takes no files, and a retry would not help. The text beside the file still goes.
        remove(id);
        toast("offInDemo");
        return true;
      }
      let problem: TextId | undefined;
      if (file !== undefined && error instanceof ApiError && REFUSED.includes(error.status)) {
        problem = error.code === "storage_full" ? "storageFull" : refusalProblem(error.code, file);
      } else if (error instanceof ApiError && error.code === "invalid_reply_to") {
        problem = "quoteInvalid";
      }
      mark([id], "failed", problem);
      return false;
    }
  };

  /** A line this operator is sending, before the server confirms it. */
  const pending = (
    body: string,
    replyTo: Quote | null,
    kind: "text" | "image" | "file" | "note",
    mentions: string[] = [],
  ): Line => ({
    id: newClientId(),
    seq: null,
    body,
    attachment: null,
    link: null,
    fromVisitor: false,
    kind,
    authorOperatorId: meId,
    authorApiKeyId: null,
    authorName: null,
    status: "sending",
    replyTo,
    editedAt: null,
    deleted: false,
    via: null,
    handoff: null,
    mentions,
    outboundId: null,
    sender: null,
    button: null,
  });

  /**
   * Sends the staged files, then the reply or the note that only the team sees, which alerts the
   * members it mentions. Each line shows at once, so the log keeps its height when the server
   * confirms it. One at a time, so the visitor gets them in the order the operator sees them: after
   * a failure, the rest wait for Retry.
   */
  const send = async (files: File[], text: OutgoingText | null) => {
    const lines: Line[] = files.map((file) => ({
      ...pending("", null, isImage(file) ? "image" : "file"),
      file,
    }));
    if (text !== null) {
      const { body, quote, isNote, mentions, preview } = text;
      lines.push({
        ...pending(body, quote, isNote ? "note" : "text", mentions),
        ...(preview !== null && { preview, link: previewCard(preview) }),
      });
    }
    await outbox.enqueue(lines);
    for (const [index, line] of lines.entries()) {
      if (await deliver(line)) continue;
      mark(
        lines.slice(index + 1).map((rest) => rest.id),
        "failed",
      );
      return;
    }
  };

  /** Puts a line the server sent back in its place. */
  const keep = (message: Message) =>
    setConfirmed((current) => mergeMessages(current, [confirmedLine(message)]));

  return {
    conversation,
    setConversation,
    online: view?.visitorOnline ?? null,
    pages: view?.visitorPages ?? [],
    welcome: view?.welcome ?? null,
    receipts: view?.receipts ?? null,
    lines,
    synced,
    older,
    loadOlder,
    loaded: synced && older === "done",
    loadFailure,
    refreshUploads,
    historyVersion,
    discard: remove,
    retry: (line: Line) => void deliver(line),
    send,
    keep,
  };
}
