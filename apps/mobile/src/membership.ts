import type { Me, Session } from "./types";

/** Where the operator can go on: this workspace, else another of theirs, or null with none left. */
export function openSession(account: Me, session: Session): Session | null {
  if (account.workspaces.some((item) => item.workspaceId === session.workspace.id)) return session;
  const [next] = account.workspaces;
  return next === undefined
    ? null
    : { ...session, workspace: { id: next.workspaceId, name: next.name } };
}
