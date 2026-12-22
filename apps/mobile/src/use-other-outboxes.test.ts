import { beforeEach, expect, test, vi } from "vitest";
import type { PendingReply } from "../outbox";
import { ApiError, ConnectionError } from "./api";
import type { Session } from "./types";
import { useOtherOutboxes } from "./use-other-outboxes";

type Post = (reply: PendingReply) => Promise<void>;
const phone = vi.hoisted(() => ({
  queues: {} as Record<string, { clientId: string; deliveryIssue: string | null }[]>,
  send: vi.fn(),
}));
vi.mock("react", () => ({ useEffect: (effect: () => unknown) => void effect() }));
vi.mock("expo/fetch", () => ({ fetch: vi.fn() }));
vi.mock("../outbox", () => ({
  workspacesWithReplies: () => Object.keys(phone.queues),
  createOutbox: ({ workspaceId }: { workspaceId: string }) => ({
    list: () => [...(phone.queues[workspaceId] ?? [])],
    async deliver(reply: PendingReply, post: Post) {
      await post(reply);
      const rest = (phone.queues[workspaceId] ?? []).filter((row) => (row as unknown) !== reply);
      phone.queues[workspaceId] = rest;
    },
    setDeliveryIssue: (reply: { deliveryIssue: string | null }, issue: string | null) => {
      reply.deliveryIssue = issue;
    },
  }),
}));
vi.mock("./api", async (load) => ({
  ...(await load<typeof import("./api")>()),
  DinghyApi: class {
    constructor(private readonly session: Session) {}
    reply = (_conversationId: string, clientId: string) =>
      phone.send(this.session.workspace.id, clientId);
  },
}));

const session: Session = {
  origin: "https://chat.example.com",
  session: "",
  operator: { id: "me", name: "Me" },
  workspace: { id: "support", name: "Support" },
};
const waiting = (clientId: string) => ({ clientId, deliveryIssue: null });
const onOffline = vi.fn();
const onIssue = vi.fn();
const look = (isActive = true) =>
  useOtherOutboxes({ session, isActive, version: 0, onOffline, onIssue });

beforeEach(() => {
  vi.clearAllMocks();
  phone.send.mockReset().mockResolvedValue(undefined);
  phone.queues = { support: [waiting("own")], sales: [waiting("first")], ops: [waiting("second")] };
});

test("replies in the other workspaces go out with the connection, each to its own workspace", async () => {
  look(false);
  expect(phone.send).not.toHaveBeenCalled();
  look();
  await vi.waitFor(() => expect(phone.queues).toMatchObject({ sales: [], ops: [] }));
  expect(phone.send.mock.calls).toEqual([
    ["sales", "first"],
    ["ops", "second"],
  ]);
  // The open workspace sends its own.
  expect(phone.queues.support).toHaveLength(1);
});

test("a lost connection keeps the replies for the next one", async () => {
  phone.send.mockRejectedValueOnce(new ConnectionError(new Error("Offline")));
  look();
  await vi.waitFor(() => expect(onOffline).toHaveBeenCalledOnce());
  expect(phone.queues.sales).toEqual([waiting("first")]);
  expect(onIssue).not.toHaveBeenCalled();
  look();
  await vi.waitFor(() => expect(phone.queues).toMatchObject({ sales: [], ops: [] }));
});

test("a reply that the server refuses says so, and does not hold up the next", async () => {
  phone.send.mockRejectedValueOnce(new ApiError(409, "conversation_closed", "Closed"));
  look();
  await vi.waitFor(() => expect(phone.queues.ops).toEqual([]));
  expect(phone.queues.sales).toEqual([{ clientId: "first", deliveryIssue: "reopen" }]);
  expect(onIssue).toHaveBeenCalledOnce();
});

test("a refusal of a reply that went with its workspace says nothing more", async () => {
  phone.send.mockImplementationOnce(async () => {
    // The account came first, and cleared the workspace that the operator left.
    phone.queues.sales = [];
    throw new ApiError(404, "not_found", "Not found");
  });
  look();
  await vi.waitFor(() => expect(phone.queues.ops).toEqual([]));
  expect(onIssue).not.toHaveBeenCalled();
});
