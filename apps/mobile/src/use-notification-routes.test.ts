import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { DinghyApi } from "./api";
import { saveSession } from "./auth";
import type { AlertReply } from "./notifications";
import { render as rerender, resetHooks } from "./test-hooks";
import type { Me, Session } from "./types";
import { useNotificationRoutes } from "./use-notification-routes";

const phone = vi.hoisted(() => ({
  receive: undefined as ((route: unknown) => void) | undefined,
  reply: undefined as ((reply: unknown) => void) | undefined,
}));
vi.mock("react", async () => (await import("./test-hooks")).hooks);
vi.mock("./auth", () => ({ saveSession: vi.fn(async () => undefined) }));
vi.mock("expo-notifications", () => ({ setNotificationHandler: vi.fn() }));
vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));
vi.mock("./notifications", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./notifications")>()),
  listenForAlerts: ({ onReply }: { onReply(reply: unknown): void }) => {
    phone.reply = onReply;
  },
  listenForReceivedNotifications: (receive: typeof phone.receive) => {
    phone.receive = receive;
  },
  openColdStartAlert: async () => undefined,
}));

const support = "11111111-1111-4111-8111-111111111111";
const sales = "22222222-2222-4222-8222-222222222222";
const chat = "33333333-3333-4333-8333-333333333333";
const session: Session = {
  origin: "https://chat.example.com",
  session: "",
  operator: { id: "ben", name: "Ben" },
  workspace: { id: support, name: "Support" },
};
const reply: AlertReply = {
  operatorId: "ben",
  workspaceId: support,
  conversationId: chat,
  body: "On it",
};
const accountIn = (...ids: string[]) =>
  ({ workspaces: ids.map((id) => ({ workspaceId: id, name: id })) }) as Me;

const openById = vi.fn();
const onReceived = vi.fn();
const onReply = vi.fn();
const onForeignReply = vi.fn();
const showWorkspace = vi.fn();
const handleFailure = vi.fn(async () => undefined);

function render(workspaceId = support) {
  rerender(() =>
    useNotificationRoutes({
      api: { me: async () => accountIn(support, sales) } as unknown as DinghyApi,
      session: { ...session, workspace: { id: workspaceId, name: workspaceId } },
      scopeKey: "scope",
      scopeRef: { current: "scope" },
      link: null,
      onLinkOpened: vi.fn(),
      openById,
      onReceived,
      onReply,
      onForeignReply,
      showWorkspace,
      handleFailure,
    }),
  );
}

beforeEach(() => vi.clearAllMocks());
afterEach(resetHooks);

test("a reply to another operator's alert is never sent as the one signed in now", () => {
  render();
  phone.reply?.({ ...reply, operatorId: "anna" });
  expect(onReply).not.toHaveBeenCalled();
  expect(onForeignReply).toHaveBeenCalledOnce();
  phone.reply?.(reply);
  expect(onReply).toHaveBeenCalledExactlyOnceWith(reply);
  expect(openById).toHaveBeenCalledExactlyOnceWith(chat);
});

test("an alert from another workspace asks for counts without opening a conversation", () => {
  render();
  phone.receive?.({ workspaceId: sales, conversationId: chat });
  expect(onReceived).toHaveBeenCalledExactlyOnceWith(null);
  phone.receive?.(reply);
  expect(onReceived).toHaveBeenLastCalledWith(chat);
  expect(showWorkspace).not.toHaveBeenCalled();
  expect(openById).not.toHaveBeenCalled();
});

test("a failed workspace switch never opens the alert after a rerender", async () => {
  render();
  const failure = new Error("storage failed");
  vi.mocked(saveSession).mockRejectedValueOnce(failure);
  phone.reply?.({ ...reply, workspaceId: sales });
  await vi.waitFor(() => expect(handleFailure).toHaveBeenCalledWith(failure));
  render();
  expect(showWorkspace).not.toHaveBeenCalled();
  expect(openById).not.toHaveBeenCalled();
});

test("a reply opens the chat once the target workspace is on screen", async () => {
  render();
  phone.reply?.({ ...reply, workspaceId: sales });
  await vi.waitFor(() =>
    expect(showWorkspace).toHaveBeenCalledWith(
      expect.objectContaining({ workspace: { id: sales, name: sales } }),
    ),
  );
  expect(openById).not.toHaveBeenCalled();
  render(sales);
  render(sales);
  expect(openById).toHaveBeenCalledExactlyOnceWith(chat);
});
