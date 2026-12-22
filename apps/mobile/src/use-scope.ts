import { useCallback, useRef } from "react";
import type { Session } from "./types";

export const scopeOf = (session: Session) =>
  `${session.origin}\n${session.workspace.id}\n${session.operator.id}`;

/**
 * The account and workspace on screen. A request compares the scope it began in with `scopeRef`
 * when it ends, so a late answer shows and saves nothing. After `endScope` that holds for all.
 */
export function useScope(session: Session) {
  const scopeKey = scopeOf(session);
  const scopeRef = useRef(scopeKey);
  const isOver = useRef(false);
  scopeRef.current = isOver.current ? "" : scopeKey;
  const endScope = useCallback(() => {
    isOver.current = true;
    scopeRef.current = "";
  }, []);
  return { scopeKey, scopeRef, endScope };
}
