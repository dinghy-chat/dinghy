import { useCallback, useEffect, useRef, useState } from "react";
import { BOT_TYPING_MS } from "../../../packages/widget/src/shared.ts";
import type { EventKind } from "../../server/src/db/schema.ts";
import type { OperatorNotice } from "../../server/src/live.ts";
import { ApiError, READ_ONLY_EVENT, type WorkspaceApi } from "./api.ts";

const FIRST_RETRY_MS = 1000;
const RETRY_LIMIT_MS = 30_000;
const PRESENCE_EVERY_MS = 10_000;
/** An office's tabs hear of the network's return together, so they connect spread over this time. */
const ONLINE_SPREAD_MS = 1000;

/**
 * Says which conversation is open, and learns who else has one open. This follows what is open, and
 * no operator's keystroke. A hidden tab keeps the operator online, as the inbox often waits in one,
 * and has no conversation open. A closing tab ends only its conversation's mark, as another tab can
 * keep the operator online, and the online mark expires on its own. `leave` is for a sign-out: it
 * ends the online mark too, and no beat follows it. Presence is best effort, so a failed request is
 * dropped: the next beat, or the expiry, puts it right.
 */
export function usePresence(api: WorkspaceApi, selected: string | null, visible: boolean) {
  const [viewers, setViewers] = useState<Record<string, string[]>>({});
  const open = useRef<string | null>(null);
  const signedOut = useRef(false);

  useEffect(() => {
    const left = open.current;
    const viewing = visible ? selected : null;
    open.current = viewing;
    let stopped = false;
    const beat = (previous: string | null) => {
      if (signedOut.current) return;
      api
        .beat(viewing, previous, !visible)
        .then((state) => {
          if (!stopped) setViewers(state.viewers);
        })
        .catch(() => {});
    };
    beat(left);
    const timer = setInterval(() => beat(null), PRESENCE_EVERY_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [api, selected, visible]);

  useEffect(() => {
    const onHide = () => {
      if (open.current !== null) api.leave(open.current, false).catch(() => {});
    };
    addEventListener("pagehide", onHide);
    return () => removeEventListener("pagehide", onHide);
  }, [api]);

  const leave = useCallback(async () => {
    signedOut.current = true;
    await api.leave(open.current, true).catch(() => {});
    return () => {
      signedOut.current = false;
    };
  }, [api]);

  return { viewers, leave };
}

export function useTabVisible(): boolean {
  const [visible, setVisible] = useState(document.visibilityState === "visible");
  useEffect(() => {
    const onVisibility = () => setVisible(document.visibilityState === "visible");
    document.addEventListener("visibilitychange", onVisibility);
    // The tab can change between the first render and this effect, with no event left to say so.
    onVisibility();
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);
  return visible;
}

/**
 * A change to a campaign, or to one of its messages, which the campaign's numbers count. The
 * settings for every campaign are the workspace's, and change with `workspace.changed`.
 */
export const isCampaignChange = (kind: EventKind) =>
  kind === "campaign.updated" ||
  kind === "workspace.changed" ||
  kind.startsWith("outbound_message.");

/**
 * Waits before the stream's next try, or until soon after `online` aborts, which it does when the
 * network comes back. It may have come back before the wait, while the last try was failing.
 */
export function waitForRetry(ms: number, online: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
    const retrySoon = () => setTimeout(resolve, Math.random() * ONLINE_SPREAD_MS);
    if (online.aborted) retrySoon();
    else online.addEventListener("abort", retrySoon, { once: true });
  });
}

/**
 * Holds the stream of changes, and counts them. Only a visible tab holds a stream, because browsers
 * allow about six HTTP/1.1 connections per origin. A tab catches up from its cursor when it becomes
 * visible again.
 */
export function useChanges(
  api: WorkspaceApi,
  visible: boolean,
  onSignedOut: () => void,
  /** A visitor's new message, live, after the stream has caught up. */
  onVisitorMessage: (conversationId: string | null) => void,
) {
  const [lost, setLost] = useState(false);
  const [version, setVersion] = useState(0);
  const [readyVersion, setReadyVersion] = useState(0);
  const [teamVersion, setTeamVersion] = useState(0);
  const [accountVersion, setAccountVersion] = useState(0);
  // Campaigns and their numbers change only with these kinds, so a chat message loads none of it.
  const [campaignVersion, setCampaignVersion] = useState(0);
  // A thread loads again only for its own conversation's changes, for a block of its visitor, or
  // for a change to the whole workspace.
  const [threads, setThreads] = useState<{ all: number; by: Record<string, number> }>({
    all: 0,
    by: {},
  });
  const cursor = useRef<string | null>(null);
  const { typing, notice, stop: stopTyping } = useVisitorTyping();
  const { typing: botTyping, notice: botNotice, stop: stopBotTyping } = useBotTyping();
  // Draft changes by conversation: a draft came, went stale, or was sent or discarded.
  const [draftChanges, setDraftChanges] = useState<Record<string, number>>({});
  const [receipts, setReceipts] = useState<Record<string, number>>({});

  useEffect(() => {
    if (!visible) return;
    const controller = new AbortController();
    let retryMs = FIRST_RETRY_MS;
    // Aborts when the network comes back after the current try started.
    let online = new AbortController();
    addEventListener("online", () => online.abort(), { signal: controller.signal });
    (async () => {
      while (!controller.signal.aborted) {
        let refusedMs: number | undefined;
        // What a stream replays before `ready` is catch-up, and makes no sound.
        let live = false;
        online = new AbortController();
        // A try that started on the dead network may never get an answer. A live stream stays.
        const stuck = new AbortController();
        online.signal.addEventListener("abort", () => {
          if (!live) stuck.abort();
        });
        const signal = AbortSignal.any([controller.signal, stuck.signal]);
        try {
          const reason = await api.stream(cursor.current, signal, {
            notice(value) {
              if (controller.signal.aborted) return;
              if (value.kind === "receipts") {
                setReceipts((current) => ({
                  ...current,
                  [value.visitorId]: (current[value.visitorId] ?? 0) + 1,
                }));
              } else if (value.kind === "typing") notice(value);
              else botNotice(value);
            },
            change(next, kind, conversationId, fromVisitor) {
              if (controller.signal.aborted) return;
              cursor.current = next;
              // The draft became this message.
              if (kind === "message.created" && fromVisitor && conversationId !== null) {
                stopTyping(conversationId);
              }
              // A key's reply ends its typing, and any message may be it.
              if (kind === "message.created" && conversationId !== null) {
                stopBotTyping(conversationId);
              }
              const isDraftChange = kind === "draft.changed" || kind === "draft.change_requested";
              if (isDraftChange && conversationId !== null) {
                setDraftChanges((current) => ({
                  ...current,
                  [conversationId]: (current[conversationId] ?? 0) + 1,
                }));
              }
              if (live && kind === "message.created" && fromVisitor) {
                onVisitorMessage(conversationId);
              }
              // React batches these, so a long catch-up becomes few loads.
              setVersion((current) => current + 1);
              // A block or unblock is on the visitor, so it changes every one of their threads.
              setThreads((current) =>
                conversationId === null || kind === "conversation.moderated"
                  ? { ...current, all: current.all + 1 }
                  : {
                      ...current,
                      by: {
                        ...current.by,
                        [conversationId]: (current.by[conversationId] ?? 0) + 1,
                      },
                    },
              );
              if (kind === "team.changed") setTeamVersion((current) => current + 1);
              if (isCampaignChange(kind)) setCampaignVersion((current) => current + 1);
              // Each changes `me`: the billing state, a suspension, the workspace's name or logo,
              // or a role or a request to remove two-step sign-in, which a banner shows.
              if (
                kind === "billing.changed" ||
                kind === "workspace.changed" ||
                kind === "team.changed"
              ) {
                setAccountVersion((current) => current + 1);
              }
            },
            ready(next) {
              if (controller.signal.aborted) return;
              live = true;
              // A first stream starts at the present, so a billing change since `me` loaded is
              // not on it.
              if (cursor.current === null) setAccountVersion((current) => current + 1);
              cursor.current = next;
              setLost(false);
              retryMs = FIRST_RETRY_MS;
              // Anything before this point is in these lists, and anything after is on the stream.
              setVersion((current) => current + 1);
              setReadyVersion((current) => current + 1);
              setThreads((current) => ({ ...current, all: current.all + 1 }));
              setTeamVersion((current) => current + 1);
              setCampaignVersion((current) => current + 1);
            },
            resync(next) {
              if (controller.signal.aborted) return;
              live = false;
              cursor.current = next;
              // The events after the old cursor are gone, and a billing change may be among them.
              setAccountVersion((current) => current + 1);
            },
          });
          // Reading /me settles it: another workspace opens, or sign-in, or this session is fine and
          // the loop below connects again, as when another window signed in with a new cookie.
          if (reason === "unauthorized") onSignedOut();
          if (reason === "lifetime") continue;
        } catch (failure) {
          if (controller.signal.aborted) return;
          if (failure instanceof ApiError && (failure.status === 401 || failure.status === 404)) {
            onSignedOut();
          }
          if (failure instanceof ApiError) refusedMs = failure.retryMs;
        }
        if (controller.signal.aborted) return;
        setLost(true);
        // A refused stream waits as long as the server says, and anything else backs off.
        if (refusedMs !== undefined) {
          await new Promise((resolve) => setTimeout(resolve, refusedMs));
          continue;
        }
        await waitForRetry(retryMs * (0.5 + Math.random() / 2), online.signal);
        // The network is often back a few seconds before the server can be reached, so the waits
        // start short again and grow from there.
        retryMs = online.signal.aborted ? FIRST_RETRY_MS : Math.min(retryMs * 2, RETRY_LIMIT_MS);
      }
    })();
    return () => controller.abort();
  }, [api, onSignedOut, onVisitorMessage, visible, notice, stopTyping, botNotice, stopBotTyping]);

  // A write refused as read-only means this page missed the change.
  useEffect(() => {
    const onReadOnly = () => setAccountVersion((current) => current + 1);
    addEventListener(READ_ONLY_EVENT, onReadOnly);
    return () => removeEventListener(READ_ONLY_EVENT, onReadOnly);
  }, []);

  const threadVersion = (id: string) => threads.all + (threads.by[id] ?? 0);
  /** Goes up when a visitor read replies or got a reply email. */
  const receiptsVersion = (visitorId: string) => receipts[visitorId] ?? 0;
  /** Goes up when a draft in this conversation changed, and on each catch-up. */
  const draftsVersion = (conversationId: string) =>
    threads.all + (draftChanges[conversationId] ?? 0);
  return {
    draftsVersion,
    botTyping,
    lost,
    version,
    readyVersion,
    threadVersion,
    receiptsVersion,
    typing,
    teamVersion,
    accountVersion,
    campaignVersion,
  };
}

/**
 * Values by conversation, each shown until the next, a stop, or BOT_TYPING_MS with no update. A
 * visitor's draft goes after the same time, as they may have left.
 */
function useExpiring<T>() {
  const [shown, setShown] = useState<Record<string, T>>({});
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const stop = useCallback((conversationId: string) => {
    clearTimeout(timers.current.get(conversationId));
    timers.current.delete(conversationId);
    setShown((current) => {
      if (!(conversationId in current)) return current;
      const { [conversationId]: _gone, ...rest } = current;
      return rest;
    });
  }, []);
  const show = useCallback(
    (conversationId: string, value: T) => {
      clearTimeout(timers.current.get(conversationId));
      timers.current.set(
        conversationId,
        setTimeout(() => stop(conversationId), BOT_TYPING_MS),
      );
      setShown((current) => ({ ...current, [conversationId]: value }));
    },
    [stop],
  );
  useEffect(() => {
    const running = timers.current;
    return () => {
      for (const timer of running.values()) clearTimeout(timer);
    };
  }, []);
  return { shown, show, stop };
}

/** The name of the bot that types in each conversation. Each goes after a while with no update. */
function useBotTyping() {
  const { shown, show, stop } = useExpiring<string>();
  const notice = useCallback(
    (value: Extract<OperatorNotice, { kind: "bot_typing" }>) => {
      if (value.typing) show(value.conversationId, value.name);
      else stop(value.conversationId);
    },
    [show, stop],
  );
  return { typing: shown, notice, stop };
}

/** Visitors' unsent drafts by conversation. Each goes after a while with no update. */
function useVisitorTyping() {
  const { shown, show, stop } = useExpiring<string>();
  const notice = useCallback(
    (value: Extract<OperatorNotice, { kind: "typing" }>) => {
      if (value.draft === "") stop(value.conversationId);
      else show(value.conversationId, value.draft);
    },
    [show, stop],
  );
  return { typing: shown, notice, stop };
}
