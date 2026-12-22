import { beforeEach, expect, test, vi } from "vitest";
import { clearOperator } from "../outbox";
import { ApiError, type DinghyApi } from "./api";
import { clearSession } from "./auth";
import type { Me, Session } from "./types";
import { useFailure } from "./use-failure";

vi.mock("react", () => ({ useCallback: (callback: unknown) => callback }));
vi.mock("expo/fetch", () => ({ fetch: vi.fn() }));
vi.mock("../outbox", () => ({ clearOperator: vi.fn() }));
vi.mock("./auth", () => ({ clearSession: vi.fn(async () => undefined) }));
vi.mock("./common", () => ({ readableError: (failure: Error) => failure.message }));

const session: Session = {
  origin: "https://chat.example.com",
  session: "",
  operator: { id: "me", name: "Me" },
  workspace: { id: "support", name: "Support" },
};
const accountIn = (...ids: string[]) =>
  ({ workspaces: ids.map((id) => ({ workspaceId: id, name: id })) }) as Me;
const missing = new ApiError(404, "not_found", "Not found");
const ended = new ApiError(401, "unauthorized", "Sign in");

const onAccount = vi.fn();
const leave = vi.fn(async () => undefined);
const onSignedOut = vi.fn();
const setError = vi.fn();
const scopeRef = { current: "support" };

const use = (me: () => Promise<Me>) =>
  useFailure({
    api: { me } as unknown as DinghyApi,
    session,
    owner: { origin: session.origin, operatorId: "me" },
    scopeKey: "support",
    scopeRef,
    endScope: () => {
      scopeRef.current = "";
    },
    onAccount,
    leaveWorkspace: { current: leave },
    onSignedOut,
    setOffline: vi.fn(),
    setError,
  });

beforeEach(() => {
  vi.clearAllMocks();
  scopeRef.current = "support";
});

test("a missing conversation is an error, and a lost membership closes the workspace", async () => {
  await use(async () => accountIn("support")).handleFailure(missing);
  expect(setError).toHaveBeenCalledExactlyOnceWith("Not found");
  expect(leave).not.toHaveBeenCalled();

  setError.mockClear();
  await use(async () => accountIn("sales")).handleFailure(missing);
  expect(leave).toHaveBeenCalledExactlyOnceWith({
    ...session,
    workspace: { id: "sales", name: "sales" },
  });
  expect(setError).not.toHaveBeenCalled();

  await use(async () => accountIn()).handleFailure(missing);
  expect(leave).toHaveBeenLastCalledWith(null);
});

test("an answer that comes after a switch still clears the left workspace, and moves nobody", async () => {
  const answer = Promise.withResolvers<Me>();
  const handled = use(() => answer.promise).handleFailure(missing);
  scopeRef.current = "sales";
  const account = accountIn("sales");
  answer.resolve(account);
  await handled;
  expect(onAccount).toHaveBeenCalledExactlyOnceWith(account);
  expect(leave).not.toHaveBeenCalled();
  expect(setError).not.toHaveBeenCalled();
});

test("a refusal that comes after a sign-out does not end the next session", async () => {
  const answer = Promise.withResolvers<Me>();
  const { checkMembership, handleFailure } = use(() => answer.promise);
  const handled = checkMembership().catch(handleFailure);
  scopeRef.current = "";
  answer.reject(ended);
  await handled;
  expect(clearSession).not.toHaveBeenCalled();
  expect(onSignedOut).not.toHaveBeenCalled();
});

test("a session that ended signs out and keeps the replies", async () => {
  await use(async () => accountIn("support")).handleFailure(ended);
  expect(clearOperator).toHaveBeenCalledWith(expect.anything(), { keepsReplies: true });
  expect(clearSession).toHaveBeenCalledOnce();
  expect(onSignedOut).toHaveBeenCalledOnce();
});
