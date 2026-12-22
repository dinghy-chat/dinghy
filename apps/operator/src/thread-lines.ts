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
  type PageView,
  type Quote,
  type ReplyReceipts,
  viaOf,
  type WelcomeChat,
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
  conversationId: string;
  meId: string;
  outbox: Outbox;
  version: number;
  receiptsVersion(visitorId: string): number;
  onBack(): void;
  onChanged(): void;
  onLoaded(conversation: Conversation): void;
}) {
  const [conversation, setConversation] = useState<Conversation | null>(null);
  const [online, setOnline] = useState<boolean | null>(null);
  const [pages, setPages] = useState<PageView[]>([]);
  const [welcome, setWelcome] = useState<WelcomeChat | null>(null);
  const [receipts, setReceipts] = useState<ReplyReceipts | null>(null);
  const [confirmed, setConfirmed] = useState<Confirmed[]>([]);
  const [historyVersion, setHistoryVersion] = useState(0);
  // A send may finish after the operator left this thread and opened a new copy of it.
  const { open } = outbox;
  useLayoutEffect(() => {
    open.current = {
      id: conversationId,
      confirm(message) {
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
  // Every page has loaded once. A long thread shows its newest page, then loads the older ones.
  const [loaded, setLoaded] = useState(false);
  // The log shows: the newest page has loaded, or a load failed and it shows what it has.
  const [shown, setShown] = useState(false);
  const lastRefresh = useRef(0);
  // Changes have their own order. An edit keeps the original message's display position.
  const changesAfter = useRef<string | null>(null);
  const refreshAll = useRef(false);
  // The oldest message loaded while older ones are left to load, so a failed page loads again.
  const olderBefore = useRef<string | null>(null);
  const pageCameIn = useRef(false);

  const load = useLatestLoad(async () => {
    const read = async (page: ForwardPosition | { before: string }) => {
      const answer = await api.messages(conversationId, page).catch((failure) => {
        // Another operator deleted this conversation.
        if (failure instanceof ApiError && failure.status === 404) onBack();
        setLoadFailure(failureText(failure, {}, "actionFailed"));
        // A failed first page shows the Loading error instead, and the retry stays hidden.
        if (pageCameIn.current) setShown(true);
        throw failure;
      });
      // Fetch history in parallel, then reconcile the first page with recovered sends.
      await outbox.ready.current;
      return answer;
    };
    const take = (page: Awaited<ReturnType<typeof read>>, reset = false) => {
      if (reset) {
        olderBefore.current = null;
        setHistoryVersion((current) => current + 1);
      }
      setLoadFailure(null);
      pageCameIn.current = true;
      setConversation(page.conversation);
      onLoaded(page.conversation);
      setOnline(page.visitorOnline);
      setPages(page.visitorPages);
      setWelcome(page.welcome);
      setReceipts(page.receipts);
      const incoming = page.messages.map(confirmedLine);
      setConfirmed((current) => mergeMessages(reset ? [] : current, incoming));
      // A stream can confirm a send whose HTTP response never arrived.
      if (page.messages.length > 0) {
        const sent = new Set(
          page.messages.filter((one) => one.authorOperatorId === meId).map((one) => one.clientId),
        );
        outbox.remove(sent);
      }
    };
    // Only the running load changes the cursors. A refresh during a read waits for the next load.
    if (refreshAll.current) {
      refreshAll.current = false;
      changesAfter.current = fromStart(changesAfter.current ?? "0");
      olderBefore.current = null;
    }
    const catchUp = (cursor: string) =>
      readMessageChanges(cursor, read, (page, reset) => {
        take(page, reset);
        changesAfter.current = page.sync?.cursor ?? "0";
      });
    if (changesAfter.current === null) {
      const newest = await read({ before: "end" });
      take(newest);
      // During a rolling upgrade the newest page may not supply a cursor yet.
      changesAfter.current = newest.sync?.cursor ?? "0";
      olderBefore.current = newest.hasMore ? (newest.messages[0]?.seq ?? null) : null;
      setShown(true);
    } else {
      await catchUp(changesAfter.current);
    }
    while (olderBefore.current !== null) {
      const page = await read({ before: olderBefore.current });
      // Older servers ignore before and send their first page again. Finish in forward order.
      if (page.messages[0]?.seq === olderBefore.current) {
        await catchUp("0");
        break;
      }
      take(page);
      olderBefore.current = page.hasMore ? (page.messages[0]?.seq ?? null) : null;
    }
    setLoaded(true);
    setShown(true);
  });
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
    online,
    pages,
    welcome,
    receipts,
    lines,
    loaded,
    shown,
    loadFailure,
    refreshUploads,
    historyVersion,
    discard: remove,
    retry: (line: Line) => void deliver(line),
    send,
    keep,
  };
}
