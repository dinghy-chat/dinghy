import { expect, test, vi } from "vitest";
import type { Session } from "./types";
import { scopeOf, useScope } from "./use-scope";

// The refs stay between renders, as React keeps them.
const hooks = vi.hoisted(() => ({ refs: [] as { current: unknown }[], index: 0 }));
vi.mock("react", () => ({
  useRef: (current: unknown) => (hooks.refs[hooks.index++] ??= { current }),
  useCallback: (callback: unknown) => callback,
}));

const session: Session = {
  origin: "https://chat.example.com",
  session: "",
  operator: { id: "me", name: "Me" },
  workspace: { id: "support", name: "Support" },
};
const render = (shown: Session) => {
  hooks.index = 0;
  return useScope(shown);
};

test("a late answer belongs to nobody after a sign-out, also when the screen draws again", () => {
  const sales = { ...session, workspace: { id: "sales", name: "Sales" } };
  expect(render(session).scopeRef.current).toBe(scopeOf(session));
  const { endScope, scopeRef } = render(sales);
  expect(scopeRef.current).toBe(scopeOf(sales));
  endScope();
  render(sales);
  expect(scopeRef.current).not.toBe(scopeOf(sales));
});
