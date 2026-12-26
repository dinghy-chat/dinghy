import { type RefObject, useCallback, useEffect, useRef } from "react";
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
import type { NotificationRoute, Session } from "./types";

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
  onForeignReply,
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
  /** A conversation in another workspace needs only a fresh icon count. */
  onReceived(conversationId: string | null): void;
  /** Queues what the operator typed in an alert, whichever workspace it is for. */
  onReply(reply: AlertReply): void;
  /** The alert was for another operator, who was signed in here before. */
  onForeignReply(): void;
  showWorkspace(next: Session): void;
  handleFailure(failure: unknown): Promise<void>;
}) {
  const pendingRoute = useRef<string | null>(null);
  const consumedColdStart = useRef(false);
  const routeRequest = useRef(0);

  const openRoute = useCallback(
    async (route: NotificationRoute) => {
      const request = ++routeRequest.current;
      if (route.workspaceId && route.workspaceId !== session.workspace.id) {
        try {
          const account = await api.me();
          if (routeRequest.current !== request || scopeRef.current !== scopeKey) return;
          const workspace = account.workspaces.find(
            (item) => item.workspaceId === route.workspaceId,
          );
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
    [api, handleFailure, openById, scopeKey, scopeRef, session, showWorkspace],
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
        if (reply.operatorId !== session.operator.id) return onForeignReply();
        onReply(reply);
        void openRoute(reply);
      },
    };
    if (!consumedColdStart.current) {
      consumedColdStart.current = true;
      void openColdStartAlert(handlers);
    }
    return listenForAlerts(handlers);
  }, [onForeignReply, onReply, openRoute, session.operator.id]);

  useEffect(() => {
    return listenForReceivedNotifications((route) => {
      if (scopeRef.current !== scopeKey) return;
      onReceived(conversationFromRoute(route, session.workspace.id));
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
  };
}
