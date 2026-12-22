import { expect, test } from "vitest";
import { openSession } from "./membership";
import type { Me, Session } from "./types";

const session: Session = {
  origin: "https://chat.example.com",
  session: "secret",
  operator: { id: "me", name: "Me" },
  workspace: { id: "support", name: "Support" },
};
const accountIn = (...ids: string[]) =>
  ({ workspaces: ids.map((id) => ({ workspaceId: id, name: id })) }) as Me;

test("a removed member goes on in another workspace, or in none", () => {
  expect(openSession(accountIn("sales", "support"), session)).toBe(session);
  expect(openSession(accountIn("sales"), session)).toEqual({
    ...session,
    workspace: { id: "sales", name: "sales" },
  });
  expect(openSession(accountIn(), session)).toBeNull();
});
