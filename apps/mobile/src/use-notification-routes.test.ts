import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { DinghyApi } from "./api";
import type { AlertReply } from "./notifications";
import type { Me, Session } from "./types";
import { useNotificationRoutes } from "./use-notification-routes";

// The refs stay between renders, as React keeps them, and each render runs every effect.
const phone = vi.hoisted(() => ({
  refs: [] as { current: unknown }[],
  index: 0,
  reply: undefined as ((reply: unknown) => void) | undefined,
}));
vi.mock("react", () => ({
  useRef: (current: unknown) => (phone.refs[phone.index++] ??= { current }),
  useCallback: (callback: unknown) => callback,
  useEffect: (effect: () => unknown) => void effect(),
}));
vi.mock("./auth", () => ({ saveSession: vi.fn(async () => undefined) }));
vi.mock("./notifications", () => ({
  conversationFromRoute: () => null,
  listenForAlerts: ({ onReply }: { onReply(reply: unknown): void }) => {
    phone.reply = onReply;
  },
  listenForReceivedNotifications: () => undefined,
  openColdStartAlert: async () => undefined,
  routeFromLink: () => ({}),
}));

const session: Session = {
  origin: "https://chat.example.com",
  session: "",
  operator: { id: "ben", name: "Ben" },
  workspace: { id: "support", name: "Support" },
};
const reply: AlertReply = {
  operatorId: "ben",
  workspaceId: "support",
  conversationId: "chat",
  body: "On it",
};
const accountIn = (...ids: string[]) =>
  ({ workspaces: ids.map((id) => ({ workspaceId: id, name: id })) }) as Me;

const onReply = vi.fn();
const onForeignReply = vi.fn();
const showWorkspace = vi.fn();
const handleFailure = vi.fn(async () => undefined);

function render(me: () => Promise<Me>) {
  phone.index = 0;
  // biome-ignore lint/correctness/useHookAtTopLevel: the mocked hooks above run anywhere.
  useNotificationRoutes({
    api: { me } as unknown as DinghyApi,
    session,
    scopeKey: "scope",
    scopeRef: { current: "scope" },
    link: null,
    onLinkOpened: vi.fn(),
    openById: vi.fn(),
    onReceived: vi.fn(),
    onReply,
    onForeignReply,
    showWorkspace,
    handleFailure,
  });
}

beforeEach(() => vi.clearAllMocks());
afterEach(() => {
  phone.refs = [];
});

test("a reply to another operator's alert is never sent as the one signed in now", () => {
  render(async () => accountIn("support"));
  phone.reply?.({ ...reply, operatorId: "anna" });
  expect(onReply).not.toHaveBeenCalled();
  expect(onForeignReply).toHaveBeenCalledOnce();
  phone.reply?.(reply);
  expect(onReply).toHaveBeenCalledExactlyOnceWith(reply);
});
