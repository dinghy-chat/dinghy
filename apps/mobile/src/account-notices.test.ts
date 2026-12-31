import { fetch } from "expo/fetch";
import { afterEach, expect, test, vi } from "vitest";
import { jsonResponse, session } from "../api-fixture.ts";
import { AccountNotices, accountNotices } from "./account-notices";
import { ApiError, DinghyApi } from "./api";
import { deliveryIssueOf } from "./delivery-issue";
import { render, resetHooks } from "./test-hooks";
import type { Palette } from "./theme";
import type { Me, Workspace } from "./types";

vi.mock("expo/fetch", () => ({ fetch: vi.fn() }));
vi.mock("./fonts", () => ({ fonts: {} }));
vi.mock("react", async () => (await import("./test-hooks")).hooks);
vi.mock("react-native", () => ({
  ScrollView: "ScrollView",
  Text: "Text",
  View: "View",
  Pressable: "Pressable",
  StyleSheet: { create: (s: unknown) => s },
}));

const now = Date.parse("2026-12-30T12:00Z");
const nextDay = "2026-12-31T12:00Z";
const me = {} as Me;
const workspace = { active: true, role: "owner" } as Workspace;
const mockFetch = vi.mocked(fetch);
afterEach(() => {
  mockFetch.mockReset();
  resetHooks();
});

test("only owners see the trial deadline and everyone sees a current email delay", () => {
  const trial = { endsAt: nextDay, emailsWaitUntil: "2026-12-30T13:00Z" };
  const notices = accountNotices(me, { ...workspace, trial }, now);
  expect(notices.map((item) => item.text)).toEqual([
    expect.stringContaining("Visitor emails resume"),
    expect.stringContaining("Trial ends"),
  ]);
  expect(accountNotices(me, { ...workspace, trial, role: "member" }, now)).toEqual(
    notices.slice(0, 1),
  );
  expect(accountNotices(me, { ...workspace, trial }, Date.parse(nextDay))).toEqual([]);
  expect(accountNotices(me, workspace, now)).toEqual([]);
});

test("a workspace that cannot take replies explains why and offers no bot action", () => {
  const paused = { ...workspace, botsPaused: true, botsPausedBy: "Ana" };
  expect(accountNotices(me, paused, now)).toEqual([
    { text: "Ana paused all bots.", action: "resumeBots" },
  ]);
  expect(accountNotices(me, { ...paused, role: "member" }, now)).toEqual([
    { text: "Ana paused all bots." },
  ]);
  expect(
    accountNotices(me, { ...paused, readOnly: true, trial: { emailsWaitUntil: null } }, now),
  ).toEqual([{ text: expect.stringContaining("trial ended") }]);
  expect(accountNotices(me, { ...paused, suspended: true }, now)).toEqual([
    { text: expect.stringContaining("suspended") },
  ]);
  expect(deliveryIssueOf(new ApiError(402, "read_only", ""))).toBe("rejected");
  expect(deliveryIssueOf(new ApiError(403, "suspended", ""))).toBe("rejected");
  expect(deliveryIssueOf(new ApiError(503, null, ""))).toBe("retry");
});

function pressFirstAction(account: Me, current: Workspace) {
  const onRefresh = vi.fn(async () => undefined);
  const onError = vi.fn(async () => undefined);
  const tree = render(() =>
    AccountNotices({
      api: new DinghyApi(session),
      me: account,
      workspace: current,
      palette: {} as Palette,
      onRefresh,
      onError,
    }),
  ) as unknown as {
    props: { children: { props: { children: { props: { onPress(): void } }[] } }[] };
  };
  tree.props.children[0]?.props.children[1]?.props.onPress();
  return { onRefresh, onError };
}

test.each([200, 409])(
  "cancel the account request even in a read-only workspace and refresh on %s",
  async (status) => {
    mockFetch.mockResolvedValueOnce(jsonResponse({}, status));
    const { onRefresh, onError } = pressFirstAction(
      { ...me, removalCompletesAt: nextDay },
      { ...workspace, readOnly: true },
    );
    await vi.waitFor(() => expect(onRefresh).toHaveBeenCalledOnce());
    expect(onError).not.toHaveBeenCalled();
    expect(mockFetch).toHaveBeenCalledWith(
      `${session.origin}/v1/operator/two-factor/removal/cancel`,
      expect.objectContaining({ method: "POST" }),
    );
  },
);

test("resume only in the open workspace and report a lost permission", async () => {
  mockFetch.mockResolvedValueOnce(jsonResponse({}, 403));
  const { onRefresh, onError } = pressFirstAction(me, { ...workspace, botsPaused: true });
  await vi.waitFor(() => expect(onError).toHaveBeenCalledOnce());
  expect(onRefresh).not.toHaveBeenCalled();
  expect(mockFetch).toHaveBeenCalledWith(
    `${session.origin}/v1/operator/workspaces/workspace-1/bots-paused`,
    expect.objectContaining({ method: "PUT", body: '{"paused":false}' }),
  );
});
