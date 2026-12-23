/** @jsxImportSource react */
import {
  Fragment,
  type ReactNode,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { Conversation, Member, ReplyReceipts, SavedReply } from "./api.ts";
import { EditComposer } from "./composer.tsx";
import { HandoffNote } from "./handoff-note.tsx";
import { Icon } from "./icons.tsx";
import { mentionsIn } from "./mentions.ts";
import { MessageMenu, QuoteBlock } from "./message.tsx";
import { lineMenu, type MessageActions, type Rights } from "./message-actions.tsx";
import { composerPicks } from "./picker.tsx";
import { shownReceipts } from "./receipts.tsx";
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
import { ErrorNote, Modal } from "./ui.tsx";
import { replyAuthor, title } from "./visitor.ts";

/**
 * The image as a file, read when the viewer opens: a phone shares only during the tap itself, and
 * a read after the tap could outlast it.
 */
function useImageFile(url: string | undefined): File | null {
  const [file, setFile] = useState<File | null>(null);
  useEffect(() => {
    if (url === undefined) return;
    let current = true;
    fetch(url)
      .then((response) => (response.ok ? response.blob() : Promise.reject(response.status)))
      .then((blob) => {
        const kind = blob.type.split("/")[1] ?? "png";
        if (current) setFile(new File([blob], `image.${kind}`, { type: blob.type }));
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [url]);
  return file;
}

/** The address of the line's image, unless it was removed. */
function viewedUrl(line: Line | undefined): string | undefined {
  const attachment = line?.attachment;
  return attachment?.removed ? undefined : attachment?.url;
}

/** A phone opens its share sheet, which has Save Image for the photos. A computer downloads it. */
function saveImage(file: File) {
  if (matchMedia("(pointer: coarse)").matches && navigator.canShare?.({ files: [file] })) {
    navigator.share({ files: [file] }).catch((error: unknown) => {
      // The operator closed the share sheet.
      if (!(error instanceof DOMException && error.name === "AbortError")) {
        toast("imageSaveFailed", false);
      }
    });
    return;
  }
  const link = document.createElement("a");
  link.href = URL.createObjectURL(file);
  link.download = file.name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href));
}

function ImageViewer({
  url,
  onClose,
  onError,
}: {
  url: string | undefined;
  onClose(): void;
  onError(): void;
}) {
  const file = useImageFile(url);
  return (
    <Modal className="viewer" isClosedByAnyClick onClose={onClose}>
      {() => (
        <>
          <img src={url} alt={t("imageAlt")} onError={onError} />
          {/* A phone has no Escape key and little backdrop around a wide image. */}
          <div className="viewer-actions">
            <button
              type="button"
              className="icon-button"
              aria-label={t("imageSave")}
              disabled={file === null}
              onClick={(event) => {
                event.stopPropagation();
                if (file !== null) saveImage(file);
              }}
            >
              <Icon name="download" size={20} />
            </button>
            <button type="button" className="icon-button" aria-label={t("close")}>
              <Icon name="close" size={20} />
            </button>
          </div>
        </>
      )}
    </Modal>
  );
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
    const behavior = smoothly && !stillMotion() ? "smooth" : "auto";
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

const stillMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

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
  const seen = useRef({ lines: lines.length, pending, last: lines.at(-1)?.id });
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
    seen.current = { lines: lines.length, pending, last: lines.at(-1)?.id };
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
    } else if (grew && lines.at(-1)?.id !== before.last) setMissed(true);
    remember();
  }, [lines.length, pending, ...bottom]);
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
      behavior: stillMotion() ? "auto" : "smooth",
    });
  };

  return { onScroll, onLeave, missed, toNewest };
}

/**
 * The thread's messages and notes, day by day, with each one's menu, its editor and the image
 * viewer. Under the last one: the bot's suggested replies and who is typing.
 */
export function ThreadLog({
  conversation,
  members,
  savedReplies,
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
  lines: Line[];
  receipts: ReplyReceipts | null;
  who: Rights;
  actions: MessageActions;
  typingDraft: string | null;
  /** The name of the bot that types a reply now, or null. */
  botTyping: string | null;
  /** The suggested replies, under the last message. */
  drafts: ReactNode;
  /**
   * The stale suggestions, folded, before the first visitor message after `before`, the newest
   * one's time. At the end when no such message is loaded.
   */
  olderDrafts: { node: ReactNode; before: string | null };
  draftCount: number;
  /** The find bar's words, or null when it is closed. */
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
  const found = useFind(log, lines, find, loaded, jump);
  const [viewing, setViewing] = useState<string | null>(null);
  const { editing, setEditing } = actions;
  const visitorName = title(conversation);
  const face = conversation.visitor.pictureUrl;
  const receiptFor = shownReceipts(lines, receipts);
  const { before } = olderDrafts;
  const staleAt =
    before === null
      ? -1
      : lines.findIndex(
          (line) => line.fromVisitor && line.createdAt !== undefined && line.createdAt > before,
        );
  // A copied link or quote may point to a page we haven't requested yet.
  const [target, setTarget] = useState(() =>
    location.hash.startsWith("#message-") ? location.hash.slice("#message-".length) : null,
  );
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

  const renderLine = (line: Line, index: number) => {
    const meta = groupMeta(lines, index, who.meId);
    return (
      <>
        {/* The welcome chat's founder has a face, as an operator does in the widget. */}
        {face !== null && line.fromVisitor && !sameSender(lines[index - 1], line) && (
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
                onOpen={openQuote}
                onImageError={onUploadError}
              />
            )
          }
          menu={
            <MessageMenu
              items={lineMenu(line, who, receipts, actions.actionsFor(line))}
              side={line.fromVisitor ? "start" : "end"}
            />
          }
          editor={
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
                  conversation.visitor,
                  members,
                  who.meId,
                  line.kind === "note",
                )}
                onEscape={() => setEditing(null)}
                above={<ErrorNote text={editing.problem} />}
              />
            ) : null
          }
          flash={flashId === line.id}
          receipt={receiptFor.get(line.id) ?? null}
          meta={meta}
          onView={() => setViewing(line.id)}
          onUploadError={onUploadError}
          onRetry={() => onRetry(line)}
          onDiscard={() => onDiscard(line.id)}
        />
      </>
    );
  };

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
                  renderLine(line, index)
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
            title={t(missed ? "newMessagesBelow" : "scrollToNewest")}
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
