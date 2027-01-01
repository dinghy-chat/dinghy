/** @jsxImportSource react */
import {
  Fragment,
  memo,
  type ReactNode,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { Conversation, ListedArticle, Member, ReplyReceipts, SavedReply } from "./api.ts";
import { EditComposer } from "./composer.tsx";
import { HandoffNote } from "./handoff-note.tsx";
import { Icon } from "./icons.tsx";
import { ImageViewer } from "./image-viewer.tsx";
import { mentionsIn } from "./mentions.ts";
import { MessageMenu, QuoteBlock } from "./message.tsx";
import { lineMenu, type MessageActions, type Rights } from "./message-actions.tsx";
import { isLessMotion, rise } from "./motion.ts";
import { composerPicks } from "./picker.tsx";
import type { EditReceipt } from "./receipt-state.ts";
import { type Receipt, seenReason, shownReceipts } from "./receipts.tsx";
import { t } from "./text.ts";
import { type Find, FindBar, firstMatch, useFind } from "./thread-find.tsx";
import {
  BotTyping,
  dayLabel,
  dayOf,
  groupMeta,
  isStatusLine,
  StatusNote,
  sameSender,
  ThreadLine,
  TypingDraft,
} from "./thread-line.tsx";
import type { Line, Older } from "./thread-lines.ts";
import { toast } from "./toast.tsx";
import { ErrorNote } from "./ui.tsx";
import { visitorName as nameOf, replyAuthor } from "./visitor.ts";

function viewedUrl(line: Line | undefined): string | undefined {
  const attachment = line?.attachment;
  return attachment?.removed ? undefined : attachment?.url;
}

const FLASH_MS = 1600;

/** Scrolls the log to a message and highlights it for a moment. False when it is not loaded. */
function useJump(log: RefObject<HTMLDivElement | null>) {
  const [flashId, setFlashId] = useState<string | null>(null);
  // Scrolls to the highlighted message again. The log calls it when its lines change under a smooth
  // scroll, which would otherwise stop halfway or go back to the newest line.
  const resume = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (flashId === null) return;
    const timer = setTimeout(() => {
      resume.current = null;
      setFlashId(null);
    }, FLASH_MS);
    return () => clearTimeout(timer);
  }, [flashId]);
  /** With `words`, a message taller than the log scrolls to its first match, not its middle. */
  const jump = (id: string, smoothly = true, words = "") => {
    const box = log.current;
    const found = box?.querySelector(`#message-${CSS.escape(id)}`);
    if (box == null || found == null) return false;
    const behavior = smoothly && !isLessMotion() ? "smooth" : "auto";
    const go = () => {
      const match =
        words !== "" && found.clientHeight > box.clientHeight ? firstMatch(found, words) : null;
      if (match === null) found.scrollIntoView({ block: "center", behavior });
      else {
        const offset = match.getBoundingClientRect().top - box.getBoundingClientRect().top;
        box.scrollTo({ top: box.scrollTop + offset - box.clientHeight / 2, behavior });
      }
    };
    go();
    resume.current = behavior === "smooth" ? go : null;
    setFlashId(id);
    return true;
  };
  return { flashId, jump, resume };
}

/** How far above the newest line the operator has scrolled before the log stops following it. */
const AWAY_PX = 80;
/** Start the next page while the operator still has room to scroll. */
const PREFETCH_SCREENS = 2;
/** Sub-pixel rounding in scrollTop on scaled displays, which is not a scroll up. */
const SCROLL_TOLERANCE_PX = 1;

/**
 * Keeps the log at its newest line while the operator is near it, and jumps to the message a copied
 * link names once it loads. Scrolled further up, the log stays put, also when older lines come in
 * above, and `missed` says a line came in below. A reply the operator sends still scrolls down.
 */
function useLogScroll(
  log: RefObject<HTMLDivElement | null>,
  body: RefObject<HTMLDivElement | null>,
  lines: Line[],
  bottom: (string | number | boolean)[],
  scrolled: { away: boolean; onAway(away: boolean): void },
  resume: ReturnType<typeof useJump>["resume"],
) {
  const { away, onAway } = scrolled;
  const [missed, setMissed] = useState(false);
  const pending = lines.filter((line) => line.seq === null).length;
  // Pending and failed sends stay below a visitor's new message.
  const last = lines[lines.length - pending - 1]?.id;
  const seen = useRef({ lines: lines.length, pending, last });
  // Live scroll state between events and renders, so a resize keeps the newest line in view without
  // undoing a scroll up or a jump whose scroll event has not arrived yet.
  const awayNow = useRef(away);
  const lastTop = useRef<number | null>(null);
  const onAwayNow = useRef(onAway);
  onAwayNow.current = onAway;
  // The line at the top of the view, and its distance below the log's top, while scrolled up.
  const anchor = useRef<{ id: string; top: number } | null>(null);
  const remember = () => {
    const box = log.current;
    if (box === null) return;
    const { top } = box.getBoundingClientRect();
    // The lines go down the log in order, so the first one not above the view is a search away.
    const shown = box.querySelectorAll("[id^='message-']");
    let low = 0;
    let high = shown.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if ((shown[middle]?.getBoundingClientRect().bottom ?? 0) > top) high = middle;
      else low = middle + 1;
    }
    const line = shown[low];
    anchor.current =
      line === undefined ? null : { id: line.id, top: line.getBoundingClientRect().top - top };
  };
  // Older lines that come in above, or a line above that an edit made longer, would move what the
  // operator reads, so the line at the top of the view keeps its place. Safari does not do this
  // itself, so the log turns the browsers' own anchoring off and does it the same everywhere.
  // biome-ignore lint/correctness/useExhaustiveDependencies: every change of the lines may move them.
  useLayoutEffect(() => {
    const box = log.current;
    const kept = anchor.current;
    if (!awayNow.current || box === null || kept === null) return;
    const line = box.querySelector(`#${CSS.escape(kept.id)}`);
    if (line === null) return;
    box.scrollTop += line.getBoundingClientRect().top - box.getBoundingClientRect().top - kept.top;
    lastTop.current = box.scrollTop;
    resume.current?.();
  }, [lines]);
  // Before the paint, so the log never shows a frame above its newest line.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only a new line or what is under the last one scrolls down.
  useLayoutEffect(() => {
    const before = seen.current;
    const grew = lines.length > before.lines;
    const sent = pending > before.pending;
    seen.current = { lines: lines.length, pending, last };
    if (sent) resume.current = null;
    if (sent || (!awayNow.current && resume.current === null)) {
      const box = log.current;
      if (box !== null) {
        box.scrollTop = box.scrollHeight;
        lastTop.current = box.scrollTop;
      }
      if (sent && awayNow.current) {
        awayNow.current = false;
        onAwayNow.current(false);
        setMissed(false);
      }
    } else if (grew && last !== before.last) setMissed(true);
    remember();
  }, [lines.length, pending, last, ...bottom]);
  // The composer mounts after this log's first layout, and drafts, receipts, images or a resize can
  // also shrink the log or grow its body while the operator is at the newest line.
  // biome-ignore lint/correctness/useExhaustiveDependencies: log, body and anchor are refs.
  useLayoutEffect(() => {
    const box = log.current;
    const content = body.current;
    if (box === null || content === null) return;
    const follow = () => {
      if (resume.current !== null) {
        resume.current();
        return;
      }
      if (awayNow.current) {
        lastTop.current = box.scrollTop;
        return;
      }
      const gap = box.scrollHeight - box.scrollTop - box.clientHeight;
      // A scroll up or a jump to a match may move scrollTop before its scroll event fires.
      if (
        lastTop.current !== null &&
        lastTop.current - box.scrollTop > SCROLL_TOLERANCE_PX &&
        gap > AWAY_PX
      ) {
        awayNow.current = true;
        lastTop.current = box.scrollTop;
        onAwayNow.current(true);
        remember();
        return;
      }
      box.scrollTop = box.scrollHeight;
      lastTop.current = box.scrollTop;
      remember();
    };
    const observer = new ResizeObserver(follow);
    observer.observe(box);
    observer.observe(content);
    return () => observer.disconnect();
  }, [log, body, resume]);

  const onScroll = () => {
    const box = log.current;
    if (box === null) return;
    remember();
    const far = box.scrollHeight - box.scrollTop - box.clientHeight > AWAY_PX;
    const wentUp = (lastTop.current ?? 0) - box.scrollTop > SCROLL_TOLERANCE_PX;
    // This event can be the log's own scroll to its newest line, late: a photo or a draft that came
    // in since made the log longer, and the resize below follows it.
    if (far && !wentUp && !awayNow.current) return;
    awayNow.current = far;
    lastTop.current = box.scrollTop;
    onAway(far);
    if (!far) setMissed(false);
  };
  // The operator scrolls elsewhere, so the log no longer goes to the highlighted message.
  const onLeave = () => {
    resume.current = null;
  };
  const toNewest = () => {
    onLeave();
    log.current?.scrollTo({
      top: log.current.scrollHeight,
      behavior: isLessMotion() ? "auto" : "smooth",
    });
  };

  return { onScroll, onLeave, missed, toNewest };
}

/**
 * Lets each new line come up into its place, but not older ones, which load above. The operator's
 * own reply does so as it goes out, and not again when the server's copy takes its place.
 */
function useRisingLines(log: RefObject<HTMLDivElement | null>, lines: Line[], meId: string) {
  const known = useRef<Set<string> | null>(null);
  useLayoutEffect(() => {
    const before = known.current;
    known.current = new Set(lines.map((line) => line.id));
    if (before === null) return;
    const first = lines.findIndex((line) => before.has(line.id));
    // The history loaded again from its start.
    if (first < 0 && before.size > 0) return;
    for (const line of lines.slice(first + 1)) {
      if (before.has(line.id) || (line.seq !== null && line.authorOperatorId === meId)) continue;
      const row = log.current?.querySelector(`#message-${CSS.escape(line.id)}`);
      if (row) rise(row);
    }
  }, [log, lines, meId]);
}

/** What a line does, the same object on each render of the log. */
interface LineActs extends Pick<MessageActions, "actionsFor"> {
  openQuote(id: string): void;
  view(id: string): void;
  refreshUploads(): void;
  retry(line: Line): void;
  discard(id: string): void;
}

/**
 * One message. Memoized, as an inbox row is, so a key, an event or a new message renders the lines
 * that changed, not the whole log: every prop is data, or stays the same between renders.
 */
const LogLine = memo(function LogLine({
  line,
  face,
  visitorName,
  seen,
  editor,
  flash,
  receipt,
  meta,
  acts,
  ...who
}: Rights & {
  line: Line;
  /** The visitor's picture above the first line of their run, or null. */
  face: string | null;
  visitorName: string;
  seen: EditReceipt | null;
  /** The inline editor, new on each render, or null for every line but the one being edited. */
  editor: ReactNode;
  flash: boolean;
  receipt: Receipt | null;
  meta: string | null;
  acts: LineActs;
}) {
  const actions = acts.actionsFor(line);
  return (
    <>
      {face !== null && (
        <div className="author-face">
          <img src={face} alt="" />
          {visitorName}
        </div>
      )}
      <ThreadLine
        line={line}
        noteBy={line.kind === "note" ? replyAuthor(line, who.meId) : null}
        quote={
          line.replyTo === null ? null : (
            <QuoteBlock
              quote={line.replyTo}
              visitorName={visitorName}
              onOpen={acts.openQuote}
              onImageError={acts.refreshUploads}
            />
          )
        }
        menu={
          <MessageMenu
            items={lineMenu(line, who, seen, actions)}
            side={line.fromVisitor ? "start" : "end"}
          />
        }
        editor={editor}
        flash={flash}
        receipt={receipt}
        meta={meta}
        onInfo={actions.info}
        onView={() => acts.view(line.id)}
        onUploadError={acts.refreshUploads}
        onRetry={() => acts.retry(line)}
        onDiscard={() => acts.discard(line.id)}
      />
    </>
  );
});

export function ThreadLog({
  conversation,
  members,
  savedReplies,
  articles,
  lines,
  receipts,
  who,
  actions,
  typingDraft,
  botTyping,
  drafts,
  olderDrafts,
  draftCount,
  find,
  scrolled,
  loaded,
  older,
  loadOlder,
  onUploadError,
  onRetry,
  onDiscard,
}: {
  conversation: Conversation;
  /** The team, to name whom a bot handed the conversation to, and to mention in a note's edit. */
  members: Member[];
  /** What `/` inserts in an edit. */
  savedReplies: SavedReply[];
  articles: ListedArticle[];
  lines: Line[];
  receipts: ReplyReceipts | null;
  who: Rights;
  actions: MessageActions;
  typingDraft: string | null;
  botTyping: string | null;
  drafts: ReactNode;
  /**
   * The stale suggestions, folded, before the first visitor message after `before`, the newest
   * one's time. At the end when no such message is loaded.
   */
  olderDrafts: { node: ReactNode; before: string | null };
  draftCount: number;
  find: Find | null;
  /** Whether the operator scrolled up from the newest line, which the thread reads too. */
  scrolled: { away: boolean; onAway(away: boolean): void };
  /** Every message has loaded once, so the find bar can go to the newest match. */
  loaded: boolean;
  older: Older;
  loadOlder(): void;
  onUploadError(): void;
  onRetry(line: Line): void;
  onDiscard(id: string): void;
}) {
  const log = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const jumping = useJump(log);
  const { flashId, jump } = jumping;
  // Before the find's own effects, so a jump to a match comes after a scroll to the newest line.
  const { onScroll, onLeave, missed, toNewest } = useLogScroll(
    log,
    body,
    lines,
    [draftCount, typingDraft !== null, botTyping !== null],
    scrolled,
    jumping.resume,
  );
  useRisingLines(log, lines, who.meId);
  const found = useFind(log, lines, actions.editing?.id, find, loaded, jump);
  const [viewing, setViewing] = useState<string | null>(null);
  const { editing, setEditing } = actions;
  const visitorName = nameOf(conversation.visitor);
  const face = conversation.visitor.pictureUrl;
  const receiptFor = shownReceipts(lines, receipts);
  const { before } = olderDrafts;
  const staleAt =
    before === null
      ? -1
      : lines.findIndex(
          (line) => line.fromVisitor && line.createdAt !== undefined && line.createdAt > before,
        );
  // A cached log can mount before the Inbox replaces the previous conversation's address.
  const [target, setTarget] = useState(() => {
    if (new URLSearchParams(location.search).get("conversation") !== conversation.id) return null;
    return location.hash.startsWith("#message-") ? location.hash.slice("#message-".length) : null;
  });
  const openQuote = (id: string) => {
    if (jump(id)) setTarget(null);
    else if (loaded) toast("quoteMissing", false);
    else setTarget(id);
  };
  // A lost send response can leave the only confirmation on an older page.
  const seeking =
    target !== null || Boolean(find?.query.trim()) || lines.some((line) => line.recovered);
  // Find counts every match. Quotes and links only need pages up to the target.
  useEffect(() => {
    if (target !== null) {
      if (jump(target, false)) {
        onScroll();
        setTarget(null);
      } else if (loaded) {
        toast("quoteMissing", false);
        setTarget(null);
      } else if (older === "ready") loadOlder();
    } else if (older === "ready" && seeking) loadOlder();
  }, [target, loaded, older, seeking, jump, onScroll, loadOlder]);

  const scrollLog = () => {
    onScroll();
    const box = log.current;
    if (
      box &&
      older === "ready" &&
      box.scrollTop < PREFETCH_SCREENS * box.clientHeight &&
      box.scrollHeight - box.scrollTop - box.clientHeight > AWAY_PX
    )
      loadOlder();
  };

  const latest = useRef({ actions, openQuote, onUploadError, onRetry, onDiscard });
  latest.current = { actions, openQuote, onUploadError, onRetry, onDiscard };
  // The same functions on each render, so a line renders again only when its own data changes.
  const [lineActs] = useState<LineActs>(() => ({
    actionsFor: (line) => latest.current.actions.actionsFor(line),
    openQuote: (id) => latest.current.openQuote(id),
    view: setViewing,
    refreshUploads: () => latest.current.onUploadError(),
    retry: (line) => latest.current.onRetry(line),
    discard: (id) => latest.current.onDiscard(id),
  }));
  const editorOf = (line: Line) =>
    editing?.id === line.id ? (
      <EditComposer
        draft={editing.draft}
        setDraft={(draft) => setEditing({ ...editing, draft })}
        onSend={(body, picked) =>
          void actions.saveEdit(
            line.id,
            body,
            line.kind === "note" ? mentionsIn(body, members, picked, line.mentions) : [],
          )
        }
        onFiles={undefined}
        picks={composerPicks(
          savedReplies,
          articles,
          conversation.visitor,
          members,
          who.meId,
          line.kind === "note",
        )}
        onEscape={() => setEditing(null)}
        above={<ErrorNote text={editing.problem} />}
      />
    ) : null;

  const more = older !== "done" && (
    <button
      type="button"
      className="text-button"
      onClick={loadOlder}
      disabled={older === "loading"}
    >
      {t(older === "failed" ? "retryOlder" : older === "loading" ? "loading" : "loadMore")}
    </button>
  );
  // A search or a jump can fail while the top of the log is out of sight.
  const showRetry = seeking && older === "failed";
  return (
    <>
      <div className="log-wrap">
        {find !== null && <FindBar find={find} found={found} />}
        {showRetry && more}
        <div
          className="log"
          role="log"
          aria-live="polite"
          ref={log}
          onScroll={scrollLog}
          onWheel={onLeave}
          onPointerDown={onLeave}
        >
          <div className="log-body" ref={body}>
            {!showRetry && more}
            {lines.length === 0 && <p className="empty">{t("noMessages")}</p>}
            {lines.map((line, index) => (
              <Fragment key={line.id}>
                {index === staleAt && olderDrafts.node}
                {line.createdAt !== undefined && dayOf(line) !== dayOf(lines[index - 1]) && (
                  <div className="day">{dayLabel(line.createdAt)}</div>
                )}
                {isStatusLine(line) ? (
                  <StatusNote line={line} meId={who.meId} />
                ) : line.handoff !== null && !line.deleted ? (
                  <HandoffNote line={line} meId={who.meId} members={members} />
                ) : (
                  <LogLine
                    line={line}
                    // The welcome chat's founder has a face, as an operator does in the widget.
                    face={line.fromVisitor && !sameSender(lines[index - 1], line) ? face : null}
                    visitorName={visitorName}
                    {...who}
                    seen={seenReason(line, receipts)}
                    editor={editorOf(line)}
                    flash={flashId === line.id}
                    receipt={receiptFor.get(line.id) ?? null}
                    meta={groupMeta(lines, index, who.meId)}
                    acts={lineActs}
                  />
                )}
              </Fragment>
            ))}
            {staleAt < 0 && olderDrafts.node}
            {typingDraft !== null && <TypingDraft draft={typingDraft} />}
            {drafts}
            {botTyping !== null && <BotTyping name={botTyping} />}
          </div>
        </div>
        {scrolled.away && (
          <button
            type="button"
            className={missed ? "to-newest missed" : "to-newest"}
            aria-label={t(missed ? "newMessagesBelow" : "scrollToNewest")}
            onClick={toNewest}
          >
            <Icon name="arrowDown" size={18} />
          </button>
        )}
      </div>
      {viewing !== null && (
        <ImageViewer
          url={viewedUrl(lines.find((line) => line.id === viewing))}
          onClose={() => setViewing(null)}
          onError={onUploadError}
        />
      )}
    </>
  );
}
