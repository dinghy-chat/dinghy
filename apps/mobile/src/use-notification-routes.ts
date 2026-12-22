import { type RefObject, useCallback, useEffect, useRef } from "react";
import { t } from "../../operator/src/text.ts";
import type { DinghyApi } from "./api";
import { saveSession } from "./auth";
import {
  type AlertReply,
  conversationFromRoute,
  listenForAlerts,
  listenForReceivedNotifications,
  openColdStartAlert,
  routeFromLink,
} from "./notifications";
import type { Me, NotificationRoute, Session } from "./types";

export function useNotificationRoutes({
  api,
  session,
  scopeKey,
  scopeRef,
  link,
  onLinkOpened,
  openById,
  onReceived,
  onReply,
  onReplyRefused,
  onAccount,
  isOffline,
  showWorkspace,
  handleFailure,
}: {
  api: DinghyApi;
  session: Session;
  scopeKey: string;
  scopeRef: RefObject<string>;
  link: string | null;
  onLinkOpened(): void;
  openById(id: string): void;
  onReceived(conversationId: string): void;
  /** Queues what the operator typed in an alert, whichever workspace it is for. */
  onReply(reply: AlertReply): void;
  /** Says why a reply typed in an alert does not go out. */
  onReplyRefused(message: string): void;
  /** Drops what waits for a workspace that the operator left. */
  onAccount(account: Me): void;
  isOffline: boolean;
  showWorkspace(next: Session): void;
  handleFailure(failure: unknown): Promise<void>;
}) {
  const pendingRoute = useRef<string | null>(null);
  const consumedColdStart = useRef(false);
  const routeRequest = useRef(0);
  // A reply queued in another workspace, until the server says whether that one can open.
  const waitingReply = useRef<AlertReply | null>(null);

  const openRoute = useCallback(
    async (route: NotificationRoute) => {
      const request = ++routeRequest.current;
      if (route.workspaceId && route.workspaceId !== session.workspace.id) {
        try {
          const account = await api.me();
          onAccount(account);
          if (routeRequest.current !== request || scopeRef.current !== scopeKey) return;
          const workspace = account.workspaces.find(
            (item) => item.workspaceId === route.workspaceId,
          );
          const isReply = waitingReply.current?.workspaceId === route.workspaceId;
          waitingReply.current = null;
          if (!workspace && isReply) onReplyRefused(t("mobileReplyLeftWorkspace"));
          if (!workspace || !route.conversationId) return;
          pendingRoute.current = route.conversationId;
          const next = {
            ...session,
            workspace: { id: workspace.workspaceId, name: workspace.name },
          };
          await saveSession(next);
          if (routeRequest.current !== request || scopeRef.current !== scopeKey) return;
          showWorkspace(next);
        } catch (failure) {
          if (routeRequest.current === request && scopeRef.current === scopeKey) {
            await handleFailure(failure);
          }
        }
        return;
      }
      if (routeRequest.current !== request || scopeRef.current !== scopeKey) return;
      const conversationId = conversationFromRoute(route, session.workspace.id);
      if (!conversationId) return;
      openById(conversationId);
    },
    [
      api,
      handleFailure,
      onAccount,
      onReplyRefused,
      openById,
      scopeKey,
      scopeRef,
      session,
      showWorkspace,
    ],
  );

  useEffect(() => {
    const target = pendingRoute.current;
    if (!target) return;
    pendingRoute.current = null;
    void openRoute({ workspaceId: session.workspace.id, conversationId: target });
  }, [openRoute, session.workspace.id]);

  useEffect(() => {
    const handlers = {
      onRoute: (route: NotificationRoute) => void openRoute(route),
      onReply(reply: AlertReply) {
        if (reply.operatorId !== session.operator.id) {
          return onReplyRefused(t("mobileReplyOtherAccount"));
        }
        onReply(reply);
        waitingReply.current = reply.workspaceId === session.workspace.id ? null : reply;
        void openRoute(reply);
      },
    };
    if (!consumedColdStart.current) {
      consumedColdStart.current = true;
      void openColdStartAlert(handlers);
    }
    return listenForAlerts(handlers);
  }, [onReply, onReplyRefused, openRoute, session.operator.id, session.workspace.id]);

  // Without a connection the other workspace could not open, so its reply waits for one.
  useEffect(() => {
    if (!isOffline && waitingReply.current !== null) void openRoute(waitingReply.current);
  }, [isOffline, openRoute]);

  useEffect(() => {
    return listenForReceivedNotifications((route) => {
      if (scopeRef.current !== scopeKey) return;
      const conversationId = conversationFromRoute(route, session.workspace.id);
      if (conversationId) onReceived(conversationId);
    });
  }, [onReceived, scopeKey, scopeRef, session.workspace.id]);

  useEffect(() => {
    if (link === null) return;
    onLinkOpened();
    const route = routeFromLink(link, session.origin);
    if (route.conversationId) void openRoute(route);
  }, [link, onLinkOpened, openRoute, session.origin]);

  return () => {
    routeRequest.current += 1;
    pendingRoute.current = null;
    waitingReply.current = null;
  };
}
