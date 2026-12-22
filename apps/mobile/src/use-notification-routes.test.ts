import { expect, test, vi } from "vitest";
import type { AlertReply } from "./notifications";
import { useNotificationRoutes } from "./use-notification-routes";

const phone = vi.hoisted(() => ({
  reply: undefined as ((reply: unknown) => void) | undefined,
}));
vi.mock("react", () => ({
  useRef: (current: unknown) => ({ current }),
  useCallback: (callback: unknown) => callback,
  useEffect: (effect: () => unknown) => void effect(),
}));
vi.mock("./auth", () => ({ saveSession: vi.fn() }));
vi.mock("./notifications", () => ({
  conversationFromRoute: () => null,
  listenForAlerts: ({ onReply }: { onReply(reply: unknown): void }) => {
    phone.reply = onReply;
  },
  listenForReceivedNotifications: () => undefined,
  openColdStartAlert: async () => undefined,
  routeFromLink: () => ({}),
}));

test("a reply to another operator's alert is never sent as the one signed in now", () => {
  const onReply = vi.fn();
  const onForeignReply = vi.fn();
  useNotificationRoutes({
    api: {} as never,
    session: {
      origin: "https://chat.example.com",
      session: "",
      operator: { id: "ben", name: "Ben" },
      workspace: { id: "support", name: "Support" },
    },
    scopeKey: "scope",
    scopeRef: { current: "scope" },
    link: null,
    onLinkOpened: vi.fn(),
    openById: vi.fn(),
    onReceived: vi.fn(),
    onReply,
    onForeignReply,
    showWorkspace: vi.fn(),
    handleFailure: vi.fn(),
  });
  const reply: AlertReply = {
    operatorId: "anna",
    workspaceId: "support",
    conversationId: "chat",
    body: "On it",
  };
  phone.reply?.(reply);
  expect(onReply).not.toHaveBeenCalled();
  expect(onForeignReply).toHaveBeenCalledOnce();
  phone.reply?.({ ...reply, operatorId: "ben" });
  expect(onReply).toHaveBeenCalledExactlyOnceWith({ ...reply, operatorId: "ben" });
});
