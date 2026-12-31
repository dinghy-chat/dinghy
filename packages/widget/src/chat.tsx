import { Fragment, render } from "preact";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { ApiError, type ChatMessage, createClient } from "./client.ts";
import {
  newClientId,
  REFRESH_LIMIT_MS,
  REFUSED,
  refusalProblem,
  uploadProblem,
} from "./compose.ts";
import { cleanContext } from "./context.ts";
import { useDraft } from "./draft.ts";
import "./globals.ts";
import { Help } from "./help.tsx";
import { type HoursState, hoursState, knownHours } from "./hours.ts";
import { loadTexts, pickLocale } from "./locale.ts";
import { EmailSlot, usePanelMotion } from "./motion.tsx";
import { Choices, type Choosable, PreviewCard, useOutbound, waitingLine } from "./outbound.tsx";
import { emit, reportConversation } from "./page-events.ts";
import { useDraftPreview, usePageReports } from "./page-reports.ts";
import {
  Branding,
  backLine,
  ChatHead,
  ChatLine,
  Composer,
  CSS,
  EmailCard,
  EmailSaved,
  EmptyLog,
  emailLayout,
  type Line,
  RateChat,
  type SceneState,
  type StagedFile,
  sayer,
  startsRun,
} from "./panel.tsx";
import { usePresence } from "./presence.ts";
import { type Quote, quoteOfReply } from "./quote.ts";
import { useReading } from "./reading.ts";
import {
  BOT_TYPING_MS,
  CONTEXT_VERSION,
  MESSAGE_MAX,
  type NudgeOptions,
  type QueuedCall,
  type Rating,
  readToken,
  rememberOpen,
  type SavedAppearance,
  type WidgetContext,
  wasOpen,
  withDefaults,
  writeToken,
} from "./shared.ts";
import { chime, prepareSound } from "./sound.ts";
import { language, setLanguage, t } from "./text.ts";
import { larger, useUnread } from "./use-unread.ts";

const MAX_TIMER_MS = 2_147_483_647;
const RETRY_LIMIT_MS = 30_000;
const RECHECK_DELAY_MS = 60_000;
/** How far from the top older messages start to load. */
const PREFETCH_PX = 400;

const hasStatus = (error: unknown, status: number): error is ApiError =>
  error instanceof ApiError && error.status === status;

const noop = () => {};
const increment = (current: number) => current + 1;

interface TypingNotice {
  kind: "typing";
  name: string;
  typing: boolean;
}

/** The server's notices are not parsed, so these check a notice's shape before it acts. */
const isNotice = (value: unknown, kind: string): value is Record<string, unknown> =>
  (value as { kind?: unknown } | null)?.kind === kind;

const isTypingNotice = (value: unknown): value is TypingNotice =>
  isNotice(value, "typing") && typeof value.name === "string" && typeof value.typing === "boolean";

/** Says once that the visitor exists, with their ID, or that a new session does not know it yet. */
function knowVisitor(context: WidgetContext, visitorId: string | null) {
  if (context.state.visitorId === visitorId) return;
  context.state.visitorId = visitorId;
  emit(context, "visitor", visitorId);
}

const position = (message: ChatMessage | undefined) => BigInt(message?.seq ?? 0);

function confirmedLine(message: ChatMessage): Line {
  const { kind, attachment } = message;
  const note = kind === "closed" || kind === "reopened" ? kind : undefined;
  return {
    ...(note && { note, rating: message.rating }),
    ...(message.outboundId !== null &&
      message.buttons.length > 0 && {
        outbound: { id: message.outboundId, buttons: message.buttons },
      }),
    id: message.id,
    seq: BigInt(message.seq),
    // A removed image or file reads as a note where it was.
    body: attachment?.removed ? t(`${attachment.type}Removed`) : (message.body ?? ""),
    attachment: attachment?.removed ? null : attachment,
    quote: message.replyTo,
    link: message.link,
    ...(message.read && { read: true }),
    fromVisitor: message.fromVisitor,
    author:
      note || message.authorId === null || message.authorName === null
        ? null
        : {
            id: message.authorId,
            name: message.authorName,
            pictureUrl: message.authorPictureUrl,
            bot: message.fromBot,
          },
    status: "sent",
  };
}

/**
 * Puts confirmed messages in commit order, before the pending lines. The last copy of a message
 * wins. A pending line with a message's client ID becomes that message, so a send whose response
 * was lost cannot stay marked as failed or appear twice. A message before `oldest` stays out, as the
 * ones between are not loaded.
 */
export function merge(lines: Line[], messages: ChatMessage[], oldest: bigint): Line[] {
  const byId = new Map<string | null, Line>(lines.map((line) => [line.id, line]));
  for (const message of messages) {
    byId.delete(message.clientId);
    byId.delete(message.id);
    if (!message.deleted) byId.set(message.id, confirmedLine(message));
  }
  // Numbers, as sort takes no bigint. Positions stay far below the largest exact one.
  const place = ({ seq }: Line) => Number(seq ?? Infinity);
  return [...byId.values()]
    .filter((line) => place(line) >= oldest)
    .sort((a, b) => place(a) - place(b));
}

interface ChatProps {
  context: WidgetContext;
  open: boolean;
  setOpen(open: boolean): void;
  /** Opened again after a reload, so it does not take the page's focus. */
  quiet: boolean;
  /** The chat was open in this tab before a reload, and the server has not said yet whether it reopens. */
  restoring: boolean;
  /** Ends the restore: the chat reopens only with an open conversation or a new, empty chat. */
  restored(reopen: boolean): void;
  /** A message that open({ message }) puts in the composer. */
  prefill: { text: string } | null;
  /** Drops the pre-filled message once the visitor sends, so a remount does not bring it back. */
  clearPrefill(value: null): void;
  /** Grows with each setContext(). */
  contextVersion: number;
  /** Undefined until the loader's request for it ends. */
  saved: SavedAppearance | undefined;
  /** Opens the chat for a message, without taking the page's focus. */
  reveal(): void;
  /** Grows with each beat that says an outbound message waits. */
  beat: number;
  /** The card that Dinghy.nudge() asked for. */
  nudgeCard: NudgeOptions | undefined;
}

/**
 * One visitor's session. identify() and reset() remount this component, so nothing from the old
 * identity survives: its stream closes, and a late response updates a component that is gone.
 */
function Chat({
  context,
  open,
  setOpen,
  quiet,
  restoring,
  restored,
  prefill,
  clearPrefill,
  contextVersion,
  saved,
  reveal,
  beat,
  nudgeCard,
}: ChatProps) {
  const { publicKey, base } = context;
  const fullPage = context.page === true;
  const [client] = useState(() => createClient(base, publicKey, undefined, !fullPage));
  const [identity] = useState(() => context.identity);
  const [token, setToken] = useState(() =>
    identity === null ? readToken(publicKey) : typeof identity === "string" ? identity : null,
  );
  // The loader's beat sends it, so a visitor signed in with an identify() function is known. The
  // loader reads it only for such a visitor.
  useEffect(() => {
    context.hostToken = token;
  }, [context, token]);
  const [openConversation, setOpenConversation] = useState(false);
  // Has a conversation, open or closed. Only such a visitor's pages are reported.
  const [chatted, setChatted] = useState(false);
  // Whether the visitor gave an email, from the server. Undefined until it answers.
  const [hasEmail, setHasEmail] = useState<boolean>();
  const [loaded, setLoaded] = useState(false);
  // A ref, as a /me answer must know whether a stream runs now, not when its request started.
  const streaming = useRef(false);
  // The newest position the stream has delivered. A send's own response does not move this, so a
  // reply that has not arrived yet cannot be marked as read.
  const [delivered, setDelivered] = useState(0n);
  const [renewing, setRenewing] = useState(typeof identity === "function");
  const [renewAttempt, setRenewAttempt] = useState(0);
  const [tokenEpoch, setTokenEpoch] = useState(0);
  const [meAnswers, setMeAnswers] = useState(0);
  const [meRechecks, setMeRechecks] = useState(0);
  const renewDelay = useRef(0);
  // An HTTP answer and the stream can arrive in either order. Only the newest status wins.
  const statusSeq = useRef(0n);
  const updateConversation = (seq: bigint, open: boolean) => {
    if (seq <= statusSeq.current) return;
    statusSeq.current = seq;
    setOpenConversation(open);
  };
  // An explicit open or close can cancel a restore without asking for the visitor again.
  const shouldRestore = useRef(restoring);
  shouldRestore.current = restoring;
  // The newest message this chat sent. A reply after it is new even inside a stream's first replay,
  // which can hold an answer to the message that started the conversation.
  const lastSent = useRef(0n);
  // The highest position the stream has sent, so a message sent again for an edit is not news.
  const highest = useRef(0n);
  // The chat opens with its newest messages. The lines hold every message from this position on, and
  // it is 0 once they hold the whole history. Each change of it comes with a change of state.
  const oldest = useRef(0n);
  const hasOlder = oldest.current > 0n;
  const alive = useRef(true);
  const [lines, setLines] = useState<Line[]>([]);
  const composerDraft = useDraft(publicKey, identity === null && token === null, prefill);
  const { draft, setOwner } = composerDraft;
  // The quote the next message carries. It shows at once, and the server's copy replaces it.
  const [quoting, setQuoting] = useState<Quote | null>(null);
  const [lost, setLost] = useState(false);
  const lastText = useRef<Promise<void> | null>(null);
  const started = useRef(0);
  const answered = useRef(0);
  const [problem, setProblem] = useState<string | null>(null);
  const [files, setFiles] = useState<StagedFile[]>([]);
  const [uploading, setUploading] = useState<string | null>(null);
  const sendingFiles = useRef(false);
  const retries = useRef(new Map<string, () => void>());
  const retryFiles = useRef<string | null>(null);
  const recovered = useCallback(() => {
    for (const retry of [...retries.current.values()]) retry();
  }, []);
  const [dropping, setDropping] = useState(false);
  // A bot that types a reply: a new object for each notice, so each one restarts the timer.
  const [botTyping, setBotTyping] = useState<{ name: string } | null>(null);
  // True once the replay of history has ended, so only a message that arrives later is "new".
  const replayed = useRef(false);
  const [viewing, setViewing] = useState<string | null>(null);
  const viewer = useRef<HTMLDialogElement>(null);
  const lastRefresh = useRef(0);
  const savingEmail = useRef(false);
  const [emailDraft, setEmailDraft] = useState("");
  // Or why the last save failed.
  const [emailState, setEmailState] = useState<"idle" | "saved" | "emailInvalid" | "emailFailed">(
    "idle",
  );
  // The help articles cover the chat, so a reply under them is neither read nor silent.
  const [helping, setHelping] = useState(false);
  // Each open starts at the chat, and so does a message that the page puts in the composer.
  // biome-ignore lint/correctness/useExhaustiveDependencies: these changes bring the chat back.
  useEffect(() => setHelping(false), [open, prefill]);
  const [visible, setVisible] = useState(document.visibilityState === "visible");
  const cursor = useRef<string | null>(null);
  // A closed panel needs only the unread messages, so its stream starts at the read position. The
  // open panel then loads the messages before it.
  const readCursor = useRef<string | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const panel = useRef<HTMLElement>(null);
  // Read by the stream's handler, which outlives a render: whether a live reply chimes now.
  const wantsChime = useRef(false);
  wantsChime.current = saved?.sound === true && (!open || !visible || helping);
  const creatingVisitor = useRef<Promise<string> | null>(null);

  useLayoutEffect(() => {
    alive.current = true;
    const onVisibility = () => setVisible(document.visibilityState === "visible");
    document.addEventListener("visibilitychange", onVisibility);
    // Another tab may have started a chat, so this tab joins it instead of starting a second one.
    const onStorage = () => {
      // Only a stored token replaces this one. A token held in memory survives a full storage.
      const stored = identity === null ? readToken(publicKey) : null;
      if (stored !== null) setToken(stored);
    };
    addEventListener("storage", onStorage);
    addEventListener("online", recovered);
    return () => {
      alive.current = false;
      document.removeEventListener("visibilitychange", onVisibility);
      removeEventListener("storage", onStorage);
      removeEventListener("online", recovered);
    };
  }, [identity, publicKey, recovered]);

  /** Asks the host for a new token now, for a send. It returns null if this identity cannot renew. */
  const renewToken = async (): Promise<string | null> => {
    if (typeof identity !== "function") return null;
    const next = await identity();
    if (alive.current) setToken(next);
    return next;
  };

  // The only background path to a new token. A rejected or failed renewal waits longer each time,
  // so a rotated secret cannot make every tab call the host and this server in a loop. The delay
  // resets only when a token works.
  // biome-ignore lint/correctness/useExhaustiveDependencies: renewAttempt asks for another try.
  useEffect(() => {
    // A hidden tab holds no stream, so it has no use for a token until it returns.
    if (!renewing || !visible || typeof identity !== "function") return;
    let stopped = false;
    const timer = setTimeout(async () => {
      try {
        const next = await identity();
        if (stopped) return;
        setToken(next);
        setTokenEpoch(increment);
        setRenewing(false);
      } catch {
        if (stopped) return;
        setLost(true);
        setRenewAttempt(increment);
      }
    }, renewDelay.current);
    renewDelay.current = Math.min(Math.max(1000, renewDelay.current * 2), RETRY_LIMIT_MS);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [identity, renewing, renewAttempt, visible]);

  // Only a visitor with a token has the flag, so one who never chatted stores nothing.
  // While a restore waits for the server, the flag stays, so another reload can still restore.
  useEffect(() => {
    if (!fullPage && !restoring) rememberOpen(publicKey, open && token !== null);
  }, [fullPage, open, publicKey, restoring, token]);

  // The panel waits for the saved look, so its words never change after it shows.
  // The chat's language is set before the saved look arrives.
  const hasLanguage = saved !== undefined;
  const shown = open && hasLanguage;
  const held = usePanelMotion(panel, shown, fullPage);
  const { log, following, seen, follow } = useReading(shown, delivered);

  useEffect(() => {
    const viewport = window.visualViewport;
    const element = panel.current;
    if (!shown || !viewport || !element) return;
    const fit = () => {
      if (viewport.scale !== 1) return;
      element.style.setProperty("--viewport-height", `${viewport.height}px`);
      element.style.setProperty("--viewport-top", `${viewport.offsetTop}px`);
    };
    fit();
    viewport.addEventListener("resize", fit);
    viewport.addEventListener("scroll", fit);
    return () => {
      viewport.removeEventListener("resize", fit);
      viewport.removeEventListener("scroll", fit);
    };
  }, [shown]);

  useEffect(() => {
    if (!shown || quiet) return;
    // On a touch screen the keyboard would cover the panel before the visitor reads it, so focus
    // goes to the panel, and a tap on the field opens the keyboard.
    if (matchMedia("(pointer: fine)").matches) input.current?.focus();
    else panel.current?.focus();
  }, [shown, quiet]);

  useEffect(() => {
    if (botTyping === null) return;
    const timer = setTimeout(() => setBotTyping(null), BOT_TYPING_MS);
    return () => clearTimeout(timer);
  }, [botTyping]);

  // Not read in render, which every keystroke brings: once for the hours, then again at each
  // opening or closing, which a timer waits for.
  const [hours, setHours] = useState<HoursState | null>(null);
  const savedHours = saved?.hours ?? null;
  useEffect(() => {
    if (savedHours === null) return setHours(null);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const update = () => {
      const state = hoursState(savedHours, Date.now());
      setHours(state);
      const change = state.open ? state.closesAt : state.reopensAt;
      // A holiday can be farther away than the browser's maximum timer delay.
      if (change !== null)
        timer = setTimeout(update, Math.min(change.getTime() - Date.now(), MAX_TIMER_MS));
    };
    update();
    return () => clearTimeout(timer);
  }, [savedHours]);

  const { online, members, canEmail, emailReplies, replySeconds } = usePresence(
    client,
    fullPage ? token : null,
    open && visible,
  );
  usePageReports(client, token, chatted && !fullPage);
  // Only into an open conversation, only when the workspace shows drafts, and not the page's
  // message until the visitor changes it.
  useDraftPreview(
    client,
    token,
    openConversation && saved?.typingPreview === true,
    composerDraft.preview,
  );

  // Like the pages, the chat's language and the page's context go only for a visitor who has
  // chatted: after the first message, on each load after that, and on each setContext(). They wait
  // for the chat's language, which comes with the saved look.
  // biome-ignore lint/correctness/useExhaustiveDependencies: contextVersion asks for a report.
  useEffect(() => {
    if (token === null || !chatted || fullPage || !hasLanguage) return;
    client.reportContext(token, language(), cleanContext(context.pageContext)).catch(() => {
      // Only a detail for operators. The next setContext() or page load tries again.
    });
  }, [chatted, client, context, contextVersion, fullPage, hasLanguage, token]);

  const outbound = useOutbound(context, client, token, {
    open,
    hasLanguage,
    alive,
    seeing: shown && visible && following && !helping,
    reveal,
    beat,
  });
  const { serverSaid, unread, isUnread, lastRead, resetRead } = useUnread(
    context,
    client,
    token,
    lines,
    loaded && (open || openConversation),
    oldest.current,
    shown && visible && loaded && !helping,
    seen,
    saved,
    outbound.unread,
  );

  // One request when a visible tab has a token gives the unread count and says whether a stream is
  // needed. A visitor with only closed conversations holds no stream. It runs again when a tab
  // becomes visible, because another tab may have read messages or started a conversation.
  // biome-ignore lint/correctness/useExhaustiveDependencies: tokenEpoch and meRechecks ask for a request.
  useEffect(() => {
    if (token === null || !visible) return;
    // A newer request replaces this one, so a late 401 cannot erase a replacement token.
    let replaced = false;
    const statusAtStart = statusSeq.current;
    // A visitor who chatted signed out, then signed in on this browser, keeps that history. The
    // chat page's token is a link's, which never merges.
    const browserToken = identity !== null && !fullPage ? readToken(publicKey) : null;
    (browserToken === null ? client.me(token) : client.meMerging(token, browserToken))
      .then((me) => {
        // Only the token this merge sent: a reset() meanwhile may have stored a new one.
        if (browserToken !== null && readToken(publicKey) === browserToken) {
          writeToken(publicKey, null);
        }
        if (replaced) return;
        renewDelay.current = 0;
        knowVisitor(context, me.visitorId);
        setOwner(me.visitorId);
        // A send or a status line during this request can be newer than its answer.
        if (statusAtStart === statusSeq.current) setOpenConversation(me.openConversation);
        // Lines from an earlier stream miss what came since, so the server's count stands until a
        // new stream is ready. Set with this answer, so no render counts the old lines meanwhile.
        if (!streaming.current) setLoaded(false);
        // Only closed conversations keep the chat closed, so a closed one does not pop up again.
        if (shouldRestore.current) restored(me.openConversation || !me.chatted);
        setChatted((current) => current || me.chatted);
        setHasEmail(me.hasEmail);
        serverSaid(me.unread, BigInt(me.lastReadSeq));
        readCursor.current = me.readCursor;
        setMeAnswers(increment);
      })
      .catch((error: unknown) => {
        if (replaced) return;
        // A refused token gets no next check: a plain string cannot renew, and a renewal or a
        // cleared token asks again by itself.
        if (!hasStatus(error, 401)) {
          setMeAnswers(increment);
          // With no answer, the widget asks for an email rather than wait for it forever.
          setHasEmail((current) => current ?? false);
          if (shouldRestore.current) restored(false);
          return;
        }
        if (identity === null) {
          writeToken(publicKey, null);
          setToken(null);
        } else if (typeof identity === "function") {
          setRenewing(true);
        }
      });
    return () => {
      replaced = true;
    };
  }, [
    client,
    context,
    fullPage,
    identity,
    publicKey,
    meRechecks,
    restored,
    token,
    tokenEpoch,
    visible,
  ]);

  // A new session after reset() starts with none, so the page hears false at once.
  useEffect(() => reportConversation(context, openConversation), [context, openConversation]);

  // Only the visible tab holds a stream, because browsers allow about six HTTP/1.1 connections per
  // origin across all tabs. A tab catches up from its cursor when it becomes visible again.
  // It also waits for the chat's language, which a removed attachment's placeholder is in.
  const wantsStream = token !== null && visible && (open || openConversation) && hasLanguage;
  // biome-ignore lint/correctness/useExhaustiveDependencies: tokenEpoch asks for a new stream.
  useEffect(() => {
    if (!wantsStream) return;
    streaming.current = true;
    let stopped = false;
    let attempt: AbortController;
    let retryMs = 1000;
    let waitToRetry = noop;
    // The network is back, so the wait starts short again. A try that started on the dead network may
    // never get an answer, and a stream that was live on it may be dead without a sign, so both end.
    const online = () => {
      retryMs = 1000;
      attempt.abort();
      waitToRetry();
    };
    addEventListener("online", online);
    let reconnecting = replayed.current;
    if (cursor.current === null && !open && readCursor.current !== null) {
      cursor.current = readCursor.current;
      // An edit of a message before it is not news.
      highest.current = lastRead;
      oldest.current = highest.current + 1n;
    }
    const receive = (messages: ChatMessage[]) => {
      for (const message of messages) {
        const seq = position(message);
        // An edit or a delete sends a message again, at or below what came before.
        const isNew = seq > highest.current;
        if (isNew) highest.current = seq;
        if (message.clientId) {
          if (retryFiles.current !== message.clientId) retries.current.delete(message.clientId);
          composerDraft.confirmed(message.clientId);
        }
        const fresh =
          isNew && (replayed.current || (lastSent.current > 0n && seq > lastSent.current));
        const { kind } = message;
        // A close ends the conversation, and a reopen brings it back, with no notice.
        if (fresh && (kind === "closed" || kind === "reopened")) {
          updateConversation(seq, kind === "reopened");
        } else if (fresh && !message.fromVisitor && !message.deleted) {
          setBotTyping(null);
          // Only a reply that arrives now, as history replays before ready.
          // configure() may change the page's own value at any time, so read it now.
          if (
            replayed.current &&
            wantsChime.current &&
            String(context.attribute("sound")) !== "false"
          )
            chime();

          // A waiting message that went in the conversation was announced when it showed.
          if (message.outboundId === null || !outbound.announced(message.outboundId)) {
            emit(context, "message:received", {
              id: message.id,
              body: message.body,
              sender: { name: message.authorName, pictureUrl: message.authorPictureUrl },
              outbound: null,
            });
          }
        }
        if (message.outboundId !== null) {
          outbound.answered({ outboundIds: [message.outboundId] });
        }
        if (message.deleted) {
          setViewing((current) => (current === message.id ? null : current));
          setQuoting((current) => (current?.id === message.id ? null : current));
        }
      }
      setDelivered(highest.current);
      setLines((current) => merge(current, messages, oldest.current));
    };
    (async () => {
      while (!stopped) {
        attempt = new AbortController();
        let refusedMs: number | undefined;
        // A replay's messages wait for its `ready`, so a long one renders once. The cursor moves only
        // then, so a connection that drops first sends them again.
        let held: ChatMessage[] = [];
        let isReplay = true;
        try {
          const reason = await client.stream(token, cursor.current, attempt.signal, {
            data(message, next) {
              if (stopped) return;
              if (isReplay) {
                held.push(message);
                return;
              }
              cursor.current = next;
              receive([message]);
            },
            notice(value) {
              if (isTypingNotice(value)) setBotTyping(value.typing ? { name: value.name } : null);
              if (isNotice(value, "outbound")) outbound.ask();
            },
            ready(next, older) {
              if (stopped) return;
              if (next !== null) cursor.current = next;
              if (older !== undefined) oldest.current = older ? position(held[0]) : 0n;
              receive(held);
              isReplay = false;
              if (reconnecting) recovered();
              replayed.current = true;
              renewDelay.current = 0;
              setLost(false);
              setLoaded(true);
              retryMs = 1000;
            },
            resync(next) {
              if (stopped) return;
              cursor.current = next;
              held = [];
              isReplay = true;
              oldest.current = 0n;
              highest.current = 0n;
              statusSeq.current = 0n;
              replayed.current = false;
              lastSent.current = 0n;
              setDelivered(0n);
              resetRead();
              setLoaded(false);
              setLines((current) => current.filter((line) => line.seq === null));
            },
          });
          if (reason === "revoked" || reason === "unauthorized") return;
          if (reason === "expired") {
            // A new token restarts this effect. A plain string cannot renew, so the stream stays
            // closed until the page calls identify() again.
            if (typeof identity === "function") setRenewing(true);
            return;
          }
          if (reason === "lifetime") continue;
        } catch (error) {
          if (stopped) return;
          if (error instanceof ApiError) {
            if (error.status === 401) {
              if (typeof identity === "function") setRenewing(true);
              return;
            }
            refusedMs = error.retryMs;
          }
        }
        if (stopped) return;
        setLost(true);
        reconnecting = true;
        // A refused stream waits as long as the server says. Otherwise, jitter, so clients do not all
        // return at once after an outage.
        await new Promise((resolve) => {
          // A second timer can only end the wait sooner, so a refused stream still waits it out.
          waitToRetry = () => setTimeout(resolve, refusedMs ?? retryMs * (0.5 + Math.random() / 2));
          waitToRetry();
        });
        if (refusedMs === undefined) retryMs = Math.min(retryMs * 2, RETRY_LIMIT_MS);
      }
    })();
    return () => {
      streaming.current = false;
      stopped = true;
      removeEventListener("online", online);
      attempt.abort();
    };
  }, [client, identity, token, tokenEpoch, wantsStream]);

  // A tab with only closed conversations holds no stream, so an operator who reopens one, replies
  // and closes it again tells it nothing. A visitor who has chatted asks /me again a minute after
  // each answer, which gives the count and starts a stream once a conversation is open.
  const wantsRecheck = token !== null && visible && chatted && !wantsStream && !renewing;
  // biome-ignore lint/correctness/useExhaustiveDependencies: each answer starts the next wait.
  useEffect(() => {
    if (!wantsRecheck) return;
    const timer = setTimeout(() => setMeRechecks(increment), RECHECK_DELAY_MS);
    return () => clearTimeout(timer);
  }, [meAnswers, wantsRecheck]);

  const ensureToken = async (): Promise<string> => {
    if (identity !== null) {
      if (token !== null) return token;
      const renewed = await renewToken();
      if (renewed === null) throw new ApiError(401);
      return renewed;
    }
    const known = token ?? readToken(publicKey);
    if (known !== null) {
      setToken(known);
      return known;
    }
    // Sends made before the first response share one visitor.
    creatingVisitor.current ??= client
      .newVisitor()
      .then((created) => {
        // After reset(), this token belongs to a session that has ended.
        if (alive.current) {
          writeToken(publicKey, created.token);
          setToken(created.token);
          knowVisitor(context, created.visitorId);
          setOwner(created.visitorId);
        }
        return created.token;
      })
      .finally(() => {
        creatingVisitor.current = null;
      });
    return creatingVisitor.current;
  };

  const updateLine = (lineId: string, changes: Partial<Pick<Line, "status" | "rating">>) =>
    setLines((current) =>
      current.map((line) => (line.id === lineId ? { ...line, ...changes } : line)),
    );

  // The line's first ID is its client ID, so a manual retry cannot create a duplicate. A text
  // answers the outbound messages the visitor read, which go in the conversation first.
  const deliver = async (
    { id: lineId, body, quote, button }: Pick<Line, "id" | "body" | "quote" | "button">,
    file?: File,
  ) => {
    const previous = lastText.current;
    const order = ++started.current;
    // A slow answer from an earlier send cannot change the newer permission notice.
    const permissionResult = (problem: string | null) => {
      if (order < answered.current) return;
      answered.current = order;
      setProblem(problem);
    };
    retries.current.delete(lineId);
    if (!file) updateLine(lineId, { status: "sending" });
    const answer = outbound.answer(button);
    try {
      const first = await ensureToken();
      if (previous) await previous;
      if (!alive.current) return;
      const post = (token: string) =>
        file === undefined
          ? client.send(token, lineId, body, quote?.id ?? undefined, answer)
          : client.sendUpload(token, lineId, file, quote?.id ?? undefined);
      const sent = await post(first).catch(async (error: unknown) => {
        // A tab open past the token's expiry asks the host for a new one and tries once more.
        // The client ID makes this safe.
        const renewed = hasStatus(error, 401) ? await renewToken() : null;
        if (renewed === null) throw error;
        return post(renewed);
      });
      if (!alive.current) return;
      composerDraft.confirmed(lineId);
      if (file === undefined) outbound.answered(answer);
      const seq = BigInt(sent.seq);
      lastSent.current = larger(lastSent.current, seq);
      emit(context, "message:sent", { body: file === undefined ? body : null });
      // The server's answer, because a stream copy or a close from the inbox can race the send.
      if (sent.conversationStarted) emit(context, "conversation:started", undefined);
      updateConversation(seq, true);
      setChatted(true);
      permissionResult(null);
      setLines((current) => merge(current, [sent], oldest.current));
    } catch (error) {
      if (!alive.current) return;
      // A block, or a site the workspace no longer serves: its allowed sites changed, or the
      // workspace became read-only or suspended during this visit.
      if (hasStatus(error, 403)) {
        permissionResult(t(error.code === "origin_not_allowed" ? "notHere" : "blocked"));
      }
      throw error;
    }
  };

  const temporary = (error: unknown) =>
    error instanceof TypeError || (error instanceof DOMException && error.name === "TimeoutError");

  const sendText = (line: Line) =>
    deliver(line).catch((error: unknown) => {
      updateLine(line.id, { status: "failed" });
      if (temporary(error)) retries.current.set(line.id, () => sendText(line));
    });

  const outgoing = (
    body: string,
    extra: Pick<Line, "quote" | "button">,
    id = newClientId(),
  ): Line => ({
    id,
    seq: null,
    body,
    attachment: null,
    fromVisitor: true,
    author: null,
    status: "sending",
    ...extra,
  });

  // New texts commit in typing order. A retry of an older line can proceed independently.
  const sendLine = (line: Line) => {
    setLines((current) => [...current, line]);
    lastText.current = sendText(line);
  };
  /** A value button answers with its label. Any other button is the hook's. */
  const choose = (one: Choosable, index: number) => {
    const button = one.buttons[index];
    if (button === undefined || button.url !== undefined || button.dismiss) {
      return outbound.press(one, index);
    }
    follow();
    outbound.readBy(one, button);
    sendLine(outgoing(button.label, { button: { outboundMessageId: one.id, index } }));
  };

  const refreshedLately = () => {
    const isRecent = Date.now() - lastRefresh.current < REFRESH_LIMIT_MS;
    if (!isRecent) lastRefresh.current = Date.now();
    return isRecent;
  };

  /**
   * Reads the messages just before a position into the lines. Answers where they start, or 0 when
   * nothing is left to read: at the start of the history, after a failure or a replay, and once the
   * panel is closed.
   */
  const loadBefore = async (before: bigint): Promise<bigint> => {
    if (token === null) return 0n;
    const asked = cursor.current;
    const page = await client.older(token, before).catch((error: unknown) => {
      // During an upgrade, a server from before this route still sends the whole history.
      if (!hasStatus(error, 404) || refreshedLately()) return;
      cursor.current = null;
      oldest.current = 0n;
      setTokenEpoch(increment);
    });
    const element = log.current;
    // A replay can leave a gap between this page and the lines.
    if (!page || !element || before < oldest.current) return 0n;
    // The stream sent something meanwhile, which can be newer than its copy in this page.
    if (asked !== cursor.current) return loadBefore(before);
    const start = page.hasOlder ? position(page.messages[0]) : 0n;
    if (start < oldest.current) oldest.current = start;
    const fromEnd = element.scrollHeight - element.scrollTop;
    // A screen reader does not read out old messages as new ones.
    element.setAttribute("aria-live", "off");
    setLines((current) => merge(current, page.messages, oldest.current));
    // Preact renders in a microtask it queued with the change, so the lines are in place here. Safari
    // does not keep the visitor's place itself when lines go in above it.
    await null;
    element.scrollTop = element.scrollHeight - fromEnd;
    return start;
  };

  const isLoadingOlder = useRef(false);
  const loadOlder = async () => {
    // The stream's `ready` moves the cursor, so a page asked for before it would be read twice.
    if (!loaded || !hasOlder || isLoadingOlder.current) return;
    isLoadingOlder.current = true;
    await loadBefore(oldest.current);
    isLoadingOlder.current = false;
  };
  const loadNearTop = () => {
    if (log.current && log.current.scrollTop < PREFETCH_PX) void loadOlder();
  };

  // After the paint, so a screen reader reads out only what comes later. Lines that do not fill the
  // panel leave it at the top.
  // biome-ignore lint/correctness/useExhaustiveDependencies: older lines turned it off, and the panel's log is a new one each time it shows.
  useEffect(() => {
    log.current?.setAttribute("aria-live", loaded ? "polite" : "off");
    loadNearTop();
  }, [lines, loaded, shown]);

  // An image's URL expires after 15 minutes. Reading the pages again gives every line a new one.
  const refreshUploads = async () => {
    if (refreshedLately()) return;
    let before = highest.current + 1n;
    while (before > oldest.current) before = await loadBefore(before);
  };

  useEffect(() => {
    if (viewing !== null) viewer.current?.showModal();
  }, [viewing]);

  const removeFile = (id: string) => setFiles((current) => current.filter((one) => one.id !== id));

  function cancelFileRetry() {
    if (retryFiles.current !== null) retries.current.delete(retryFiles.current);
    retryFiles.current = null;
  }

  const sendBatch = async (batch: StagedFile[], body: string) => {
    if (sendingFiles.current) return;
    cancelFileRetry();
    sendingFiles.current = true;

    try {
      for (const [index, item] of batch.entries()) {
        try {
          setUploading(item.id);
          await deliver({ body: "", id: item.id, quote: quoting }, item.file);
        } catch (error) {
          const refused = error instanceof ApiError && REFUSED.includes(error.status);
          const reason = refused
            ? t(error.code === "storage_full" ? "noRoom" : refusalProblem(error.code, item.file))
            : t("fileRetry");
          setFiles((current) =>
            current.map((one) => (one.id === item.id ? { ...one, error: reason, refused } : one)),
          );
          if (temporary(error)) {
            retryFiles.current = item.id;
            retries.current.set(item.id, () => void sendBatch(batch.slice(index), body));
          }
          return;
        }
        if (!alive.current) return;
        removeFile(item.id);
      }
      const id = body ? composerDraft.submit() : null;
      if (id !== null) {
        const line = outgoing(body, { quote: quoting }, id);
        clearPrefill(null);
        sendLine(line);
      }
      setQuoting(null);
    } finally {
      sendingFiles.current = false;
      setUploading(null);
    }
  };

  const submit = (event: Event) => {
    event.preventDefault();
    const batch = files.filter((one) => !one.refused);
    const body = draft.trim();
    if (sendingFiles.current || (!batch.length && !body)) return;
    follow();
    void sendBatch(batch, body);
  };

  const stageFiles = (selected: Iterable<File>) => {
    if (sendingFiles.current) return;
    cancelFileRetry();
    const additions = Array.from(selected, (file) => {
      const problem = uploadProblem(file, saved?.visitorFiles === true);
      return { file, id: newClientId(), error: problem && t(problem), refused: problem !== null };
    });
    setFiles((current) => [...current, ...additions]);
  };

  const saveEmail = async (event: Event) => {
    event.preventDefault();
    if (savingEmail.current) return;
    savingEmail.current = true;
    const email = emailDraft.trim();
    try {
      const form = event.currentTarget as HTMLFormElement;
      await client.saveEmail(await ensureToken(), email);
      setEmailDraft(email);
      // Once the focused form is replaced, keep keyboard navigation in the conversation.
      if (form.contains(context.shadow.activeElement)) {
        panel.current?.focus({ preventScroll: true });
      }
      setEmailState("saved");
    } catch (error) {
      savingEmail.current = false;
      // The server checked the address, so only a 400 means it is wrong.
      setEmailState(hasStatus(error, 400) ? "emailInvalid" : "emailFailed");
    }
  };

  /** Rates the closed chat. The stream brings the answer to this visitor's other tabs. */
  const rate = async (line: Line, rating: Rating) => {
    if (token === null) return;
    try {
      await client.rate(token, line.id, rating);
      setProblem(null);
      updateLine(line.id, { rating });
    } catch {
      setProblem(t("emailFailed"));
    }
  };

  // A card waits for the settings too, for its theme and words, and none shows over the chat.
  if (saved === undefined) return null;
  if (!open && !held) {
    // The page's card goes first, as the page asked for it at this moment. Its text is plain, so
    // a link in it cannot open a page as well as the chat. Closing it alone keeps the pulse of a
    // waiting outbound message.
    if (nudgeCard !== undefined) {
      return (
        <PreviewCard
          message={<p class="msg">{nudgeCard.text}</p>}
          onOpen={() => {
            context.nudge(false);
            context.chat?.open(nudgeCard.message);
          }}
          onClose={() => {
            if (outbound.unread === 0) return context.nudge(false);
            context.nudgeCard = undefined;
            context.chat?.card();
          }}
        />
      );
    }
    const { card } = outbound;
    const openChat = () => setOpen(true);
    return card === undefined ? null : (
      <PreviewCard
        message={
          <ChatLine
            line={waitingLine(card)}
            showAuthor
            onView={openChat}
            onUploadError={noop}
            onRetry={noop}
          />
        }
        onOpen={openChat}
        onClose={() => outbound.hide(card.id)}
      >
        <Choices one={card} onPress={(index) => choose(card, index)} />
      </PreviewCard>
    );
  }
  const everChatted = chatted || lines.length > 0;
  const closed = hours?.open === false;
  const sceneState: SceneState =
    online === false || closed
      ? "away"
      : lines.length === 0 && online === null
        ? "empty"
        : "waiting";
  const say = sayer(saved, emailReplies);
  const mascot = (context.attribute("mascot") ?? String(saved.mascot)) !== "false";
  // Only a visitor the host site did not sign in, only when this server sends email, and never
  // again once the server holds an email. A failed save keeps the form and its error, even when
  // it made the visitor, so its result is known without the server.
  const email = emailLayout(
    // Outside business hours the reply comes later, so the chat asks for an email: before the
    // first message, or after it for a visitor who has chatted.
    closed ? (everChatted ? "after_first" : "before_first") : saved.emailAsk,
    {
      mayAsk: canEmail && identity === null && emailState !== "saved" && hasEmail !== true,
      chatted: everChatted,
      known: token === null || hasEmail !== undefined || emailState !== "idle",
    },
  );
  const emailCard = (
    <EmailCard
      face={saved.team[0] ?? null}
      emailReplies={emailReplies}
      afterFirst={email.composer}
      email={emailDraft}
      bad={emailState === "idle" || emailState === "saved" ? null : emailState}
      onInput={setEmailDraft}
      onSubmit={saveEmail}
    />
  );
  // After the first message, the card, then the line that replaces it, stays in the conversation
  // right after the visitor's first message, so it never reads as a second message box. It waits
  // until that message is loaded.
  const emailInLog = (
    <EmailSlot
      view={emailState === "saved" ? "saved" : email.form && email.composer ? "ask" : "empty"}
    >
      {emailState === "saved" ? (
        <EmailSaved email={emailDraft} emailReplies={emailReplies} />
      ) : (
        email.form && email.composer && emailCard
      )}
    </EmailSlot>
  );
  const fromVisitor = lines.map((line) => line.fromVisitor);
  const emailAt = hasOlder ? null : fromVisitor.indexOf(true);
  // A message's buttons show until the visitor writes after it, or dismisses it.
  const answeredAt = fromVisitor.lastIndexOf(true);
  const waiting = outbound.waiting.map((one) => ({ one, line: waitingLine(one) }));
  const lineChoices = (line: Line, index: number) => {
    const one = line.outbound;
    if (one === undefined || index < answeredAt || outbound.isHidden(one.id)) return null;
    return <Choices one={one} onPress={(choice) => choose(one, choice)} />;
  };

  const openHelp = saved.hasArticles ? () => setHelping(true) : undefined;
  // Only the chat that ended last, until the visitor writes again, and only when someone answered
  // what they wrote since the close before.
  const last = lines.at(-1);
  const closedAt = lines
    .slice(0, -1)
    .map((line) => line.note)
    .lastIndexOf("closed");
  const repliedAt = lines.map((line) => line.author !== null).lastIndexOf(true);
  // A chat longer than the loaded lines counts as answered, as its start is not here to tell.
  const isAnswered =
    (hasOlder && closedAt === -1) ||
    (repliedAt > closedAt && fromVisitor.lastIndexOf(true, repliedAt) > closedAt);
  const rated = saved.rating && last?.note === "closed" && isAnswered ? last : null;

  return (
    <section
      ref={panel}
      inert={!shown}
      tabIndex={-1}
      class={`panel${fullPage ? " page" : ""}${dropping ? " drop" : ""}${helping ? " helping" : ""}`}
      onDragOver={(event) => {
        // A drag of selected text keeps its normal behavior.
        if (!event.dataTransfer?.types.includes("Files")) return;
        event.preventDefault();
        setDropping(true);
      }}
      onDragLeave={() => setDropping(false)}
      onDrop={(event) => {
        setDropping(false);
        if (!event.dataTransfer?.types.includes("Files")) return;
        event.preventDefault();
        if (email.composer && !helping) stageFiles(event.dataTransfer.files);
      }}
      aria-label={say("title")}
      onKeyDown={(event) => {
        if (event.key === "Escape" && !fullPage) setOpen(false);
      }}
    >
      <ChatHead
        scene={sceneState}
        online={online}
        members={members}
        replySeconds={replySeconds}
        saved={saved}
        say={say}
        back={closed && hours.reopensAt ? backLine(hours.reopensAt, new Date()) : undefined}
        onHelp={openHelp}
        {...(fullPage ? {} : { onClose: () => setOpen(false) })}
      />
      <div class="log" tabIndex={-1} role="log" aria-live="off" ref={log} onScroll={loadNearTop}>
        <div class="history">
          {hasOlder && (
            <button
              class="jump"
              type="button"
              onClick={() => {
                // The button goes with the last page, so the focus moves to the log.
                log.current?.focus({ preventScroll: true });
                void loadOlder();
              }}
            >
              {t("older")}
            </button>
          )}
          {lines.length === 0 && !hasOlder && outbound.waiting.length === 0 && (
            <EmptyLog
              base={base}
              mascot={mascot && (token === null || loaded)}
              greeting={say("empty")}
              onHelp={openHelp}
            />
          )}
          {lines.map((line, index) => {
            const previous = lines[index - 1];
            const showAuthor = startsRun(line, previous);
            const newTurn = line.fromVisitor !== previous?.fromVisitor || showAuthor;
            return (
              <div
                class={newTurn ? "entry turn" : "entry"}
                key={line.id}
                data-seq={line.seq?.toString()}
              >
                <ChatLine
                  line={line}
                  showAuthor={showAuthor}
                  onView={() => setViewing(line.id)}
                  onUploadError={refreshUploads}
                  onRetry={() => sendText(line)}
                  onReply={
                    line.fromVisitor || line.note || line.seq === null || !openConversation
                      ? undefined
                      : () => {
                          if (sendingFiles.current) return;
                          cancelFileRetry();
                          setQuoting(quoteOfReply(line));
                          input.current?.focus();
                        }
                  }
                />
                {lineChoices(line, index)}
                {line === rated && (
                  <RateChat rating={line.rating ?? null} onRate={(to) => void rate(line, to)} />
                )}
                {index === emailAt && emailInLog}
              </div>
            );
          })}
          {emailAt === -1 && emailInLog}
          {waiting.map(({ one, line }, index) => (
            <Fragment key={one.id}>
              <ChatLine
                line={line}
                showAuthor={startsRun(line, waiting[index - 1]?.line ?? lines.at(-1))}
                onView={noop}
                onUploadError={refreshUploads}
                onRetry={noop}
              />
              <Choices one={one} onPress={(choice) => choose(one, choice)} />
            </Fragment>
          ))}
          {botTyping !== null && (
            <div class="notice">{t("botTyping").replace("{name}", botTyping.name)}</div>
          )}
        </div>
      </div>
      {!following && unread > 0 && (
        <button
          class="jump"
          type="button"
          onClick={() => {
            const element = log.current;
            if (!element) return;
            const next = lines.find(isUnread);
            const entry = next && element.querySelector(`[data-seq="${next.seq}"]`);
            element.focus({ preventScroll: true });
            element.scrollTop += entry
              ? entry.getBoundingClientRect().top - element.getBoundingClientRect().top
              : element.scrollHeight;
          }}
        >
          {"↓ "}
          {t("newReply")}
        </button>
      )}
      {lost && (
        <div class="notice" role="status">
          {t("reconnecting")}
        </div>
      )}
      {viewing !== null && (
        // biome-ignore lint/a11y/useKeyWithClickEvents: Escape closes a dialog.
        <dialog
          ref={viewer}
          onClose={() => setViewing(null)}
          onClick={() => viewer.current?.close()}
        >
          <img
            src={lines.find((line) => line.id === viewing)?.attachment?.url}
            alt={t("imageAlt")}
            onError={refreshUploads}
          />
        </dialog>
      )}
      {problem !== null && (
        <div class="notice bad" role="alert">
          {problem}
        </div>
      )}
      <EmailSlot dock view={email.composer ? "compose" : email.form ? "ask" : "empty"}>
        {email.form && !email.composer && emailCard}
        {email.composer && (
          <Composer
            draft={draft}
            inputRef={input}
            files={files}
            uploading={uploading}
            onRemove={(id) => {
              cancelFileRetry();
              removeFile(id);
            }}
            onDraft={(value) => {
              cancelFileRetry();
              composerDraft.type(value);
            }}
            onSubmit={submit}
            onFiles={stageFiles}
            filesAllowed={saved.visitorFiles}
            quoting={quoting}
            onUnquote={() => {
              cancelFileRetry();
              setQuoting(null);
            }}
          />
        )}
      </EmailSlot>
      <Branding />
      {helping && (
        <Help
          client={client}
          token={fullPage ? token : null}
          hasReply={unread > 0}
          onBack={() => {
            setHelping(false);
            panel.current?.focus({ preventScroll: true });
          }}
          onClose={fullPage ? undefined : () => setOpen(false)}
        />
      )}
    </section>
  );
}

export function Root({ context }: { context: WidgetContext }) {
  const { publicKey } = context;
  // A visitor with a token who had the chat open in this tab finds it open after a reload, once the
  // server says it holds an open conversation. It starts closed, so it never flashes open and shut.
  const [remembered] = useState(
    () =>
      context.page !== true &&
      (context.identity !== null || readToken(publicKey) !== null) &&
      wasOpen(publicKey),
  );
  const [open, setOpenState] = useState(false);
  // The state changes at once, so a toggle() right after a close() sees it closed.
  const setOpen = useCallback(
    (next: boolean) => {
      context.state.open = next;
      setOpenState(next);
    },
    [context],
  );
  // The visitor or a message opens the chat here, which ends the pulse and the page's card at
  // once, so a nudge() made right after it stays. The loader's open() ends them itself, so an
  // open() it replays here leaves a card the page made since.
  const openHere = useCallback(
    (next: boolean) => {
      if (next) context.nudge(false);
      setOpen(next);
    },
    [context, setOpen],
  );
  const [restoring, setRestoring] = useState(remembered);
  const restored = useCallback(
    (reopen: boolean) => {
      setRestoring(false);
      if (reopen) setOpen(true);
    },
    [setOpen],
  );
  const [quiet, setQuiet] = useState(remembered);
  // A message opens the chat, and the focus stays where the visitor had it.
  const reveal = useCallback(() => {
    setQuiet(true);
    openHere(true);
  }, [openHere]);
  const [session, setSession] = useState(0);
  const [prefill, setPrefill] = useState<{ text: string } | null>(null);
  const [contextVersion, setContextVersion] = useState(0);
  const [beat, setBeat] = useState(0);
  const [nudgeCard, setNudgeCard] = useState(context.nudgeCard);
  const [saved, setSaved] = useState<SavedAppearance>();
  // The loader's answer, which also gave the launcher its look. The theme is the panel's alone.
  // With no answer the defaults apply, as on the launcher. A workspace that serves no widget has
  // no launcher, but its chat link's page still needs words.
  useEffect(() => {
    context.appearance.then(async (answer) => {
      const found = withDefaults(answer);
      const locale = pickLocale(context.attribute("locale"), found.language, navigator.languages);
      setLanguage(locale, await loadTexts(context.base, locale));
      // The loader has only English, so the chat puts the label launcher's default title in the
      // chat's language once it runs.
      const label = context.shadow.querySelector(".launcher b");
      if (label !== null && found.title === null) label.textContent = t("title");
      context.shadow.host.setAttribute("data-theme", found.theme);
      setSaved({ ...found, hours: knownHours(found.hours) });
    });
  }, [context]);
  // A layout effect, so identify() or reset() right after the first render still reaches this.
  useLayoutEffect(() => {
    const handlers = {
      open(message: string | undefined) {
        setRestoring(false);
        setOpen(true);
        setQuiet(false);
        if (typeof message === "string") setPrefill({ text: message.slice(0, MESSAGE_MAX) });
      },
      close: () => {
        setRestoring(false);
        setOpen(false);
      },
      session: () => {
        // A reset leaves no identity, and the next visitor must not get this one's draft. Nor its
        // ID: the new session's visitor is known once the server answers. Only the chat sets it.
        if (context.identity === null) setPrefill(null);
        knowVisitor(context, null);
        setSession(increment);
      },
      context: () => setContextVersion(increment),
      outbound: () => setBeat(increment),
      card: () => setNudgeCard(context.nudgeCard),
    };
    context.chat = handlers;
    context.state.ready = true;
    emit(context, "ready", undefined);
    const { wanted } = context;
    context.wanted = undefined;
    if (wanted !== undefined) handlers.open(wanted[0]);
  }, [context, setOpen]);
  const shown = useRef(false);
  useEffect(() => {
    if (open === shown.current) return;
    shown.current = open;
    const launcher = context.shadow.querySelector<HTMLElement>(".launcher");
    launcher?.classList.toggle("opened", open);
    // The focused element is gone after a close, so a keyboard user returns to the launcher.
    if (!open) launcher?.focus();
    emit(context, open ? "open" : "close", undefined);
  }, [context, open]);
  return (
    <Chat
      key={session}
      context={context}
      open={open}
      setOpen={openHere}
      quiet={quiet}
      restoring={restoring}
      restored={restored}
      prefill={prefill}
      clearPrefill={setPrefill}
      contextVersion={contextVersion}
      saved={saved}
      reveal={reveal}
      beat={beat}
      nudgeCard={nudgeCard}
    />
  );
}

/** What every released loader puts on its context, and all that replaceLoader reads. */
type OlderContext = Pick<
  WidgetContext,
  "publicKey" | "base" | "shadow" | "identity" | "pageContext" | "wanted" | "listeners"
>;

/**
 * A tab that stayed open through a release still runs the loader it started with, and its context
 * may not fit this bundle. The current loader takes its place, with the page's identity, page
 * context, callbacks and pending open, and loads this bundle again. A configure() or hide() call
 * the page made is lost until the page makes it again.
 */
function replaceLoader(old: OlderContext) {
  // A loader that adds its host once the saved look arrives may still add it, so it goes empty.
  old.shadow.replaceChildren();
  old.shadow.host.remove();
  const calls: QueuedCall[] = [];
  if (old.identity !== null) calls.push(["identify", old.identity]);
  if (old.pageContext !== null) calls.push(["setContext", old.pageContext]);
  for (const [event, callbacks] of Object.entries(old.listeners)) {
    for (const callback of callbacks ?? []) calls.push(["on", event, callback]);
  }
  if (old.wanted !== undefined) calls.push(["open", { message: old.wanted[0] }]);
  globalThis.Dinghy = { q: calls };
  const original = [...document.scripts].find((script) => script.dataset.key === old.publicKey);
  const script = document.createElement("script");
  Object.assign(script.dataset, original?.dataset, { key: old.publicKey });
  // An address of its own, so the browser cannot answer with the old loader from its cache.
  script.src = `${old.base}loader.js?v=${CONTEXT_VERSION}`;
  document.head.append(script);
}

const context = globalThis.__dinghy;
if (context !== undefined && context.version !== CONTEXT_VERSION) replaceLoader(context);
else if (context !== undefined) {
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(CSS);
  context.shadow.adoptedStyleSheets = [...context.shadow.adoptedStyleSheets, sheet];
  // A modal's focus trap listens on the document, so it must not see focus move inside the chat.
  // The same goes for a site's keyboard shortcuts, which cannot see that the target is a textarea.
  for (const type of ["focusin", "focusout", "keydown", "keypress", "keyup"]) {
    context.shadow.host.addEventListener(type, (event) => event.stopPropagation());
  }
  // Only for a workspace that plays the chime: an audio context holds the device's audio output.
  context.appearance.then((answer) => {
    if (withDefaults(answer).sound) prepareSound(context.shadow);
  });
  const mount = document.createElement("div");
  context.shadow.append(mount);
  render(<Root context={context} />, mount);
}
