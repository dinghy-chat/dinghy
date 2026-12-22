import { type RefObject, useCallback } from "react";
import { clearOperator, type ReplyScope } from "../outbox";
import { ApiError, ConnectionError, type DinghyApi } from "./api";
import { clearSession } from "./auth";
import { readableError } from "./common";
import { openSession } from "./membership";
import type { Me, Session } from "./types";

/** What the app does when the server refuses a request or cannot be reached. */
export function useFailure({
  api,
  session,
  owner,
  scopeKey,
  scopeRef,
  endScope,
  onAccount,
  leaveWorkspace,
  onSignedOut,
  setOffline,
  setError,
}: {
  api: DinghyApi;
  session: Session;
  owner: Pick<ReplyScope, "origin" | "operatorId">;
  scopeKey: string;
  scopeRef: RefObject<string>;
  endScope(): void;
  onAccount(account: Me): void;
  /** Goes on in `next`, or signs out when the operator has no workspace left. */
  leaveWorkspace: RefObject<(next: Session | null) => Promise<void>>;
  onSignedOut(): void;
  setOffline(isOffline: boolean): void;
  setError(message: string): void;
}) {
  /** Closes this workspace when the operator is no longer in it, and says whether it stays open. */
  const checkMembership = useCallback(async () => {
    const account = await api.me();
    onAccount(account);
    if (scopeRef.current !== scopeKey) return false;
    const next = openSession(account, session);
    if (next === session) return true;
    await leaveWorkspace.current(next);
    return false;
  }, [api, leaveWorkspace, onAccount, scopeKey, scopeRef, session]);

  const handleFailure = useCallback(
    async (failure: unknown) => {
      // It is about another workspace, or a session that someone signed out of meanwhile.
      if (scopeRef.current !== scopeKey) return;
      // A removed member gets the same answer as for a conversation that is gone.
      if (failure instanceof ApiError && failure.status === 404) {
        const isOpen = await checkMembership().catch(() => true);
        if (!isOpen || scopeRef.current !== scopeKey) return;
      }
      if (failure instanceof ApiError && failure.status === 401) {
        endScope();
        clearOperator(owner, { keepsReplies: true });
        await clearSession();
        onSignedOut();
        return;
      }
      if (failure instanceof ConnectionError) {
        setOffline(true);
        return;
      }
      setError(readableError(failure));
    },
    [checkMembership, endScope, onSignedOut, owner, scopeKey, scopeRef, setError, setOffline],
  );
  return { checkMembership, handleFailure };
}
