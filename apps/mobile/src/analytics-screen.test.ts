import { beforeEach, expect, test, vi } from "vitest";

const fetchMock = vi.hoisted(() => vi.fn());

vi.mock("expo/fetch", () => ({ fetch: fetchMock }));

import { DinghyApi } from "./api.ts";

beforeEach(() => {
  fetchMock.mockReset();
});

const api = new DinghyApi({
  origin: "https://dinghy.example",
  session: "dinghy.session=secret",
  operator: { id: "operator-1", name: "Ada" },
  workspace: { id: "workspace-1", name: "Support" },
});

test("analytics stays inside the signed-in workspace and sends the selected period", async () => {
  fetchMock.mockResolvedValueOnce(Response.json({}));

  await api.analytics(30, "Europe/Paris");

  expect(fetchMock).toHaveBeenCalledOnce();
  expect(fetchMock.mock.calls[0]?.[0]).toBe(
    "https://dinghy.example/v1/operator/workspaces/workspace-1/analytics?days=30&tz=Europe%2FParis",
  );
  expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({
    credentials: "omit",
    headers: {
      Cookie: "dinghy.session=secret",
      Origin: "https://dinghy.example",
    },
  });
});

test("site visits and the next page of chats use the workspace, period and report cut-off", async () => {
  const report = { days: 7, timeZone: "America/New_York", asOf: "2026-12-01T04:30:00Z" };
  fetchMock.mockResolvedValueOnce(Response.json({ visits: 32 }));
  fetchMock.mockResolvedValueOnce(Response.json({ rows: [{ id: "old" }], more: false }));
  expect(await api.visitorStats(7, report.timeZone)).toEqual({ visits: 32 });
  expect(await api.reportConversations(report, "noReplyClosed", 25)).toEqual({
    rows: [{ id: "old" }],
    more: false,
  });
  const base = "https://dinghy.example/v1/operator/workspaces/workspace-1";
  expect(fetchMock.mock.calls[0]?.[0]).toBe(`${base}/visitors/stats?days=7&tz=America%2FNew_York`);
  const url = new URL(fetchMock.mock.calls[1]?.[0]);
  expect(url.origin + url.pathname).toBe(`${base}/analytics/conversations`);
  expect(Object.fromEntries(url.searchParams)).toEqual({
    group: "noReplyClosed",
    days: "7",
    tz: report.timeZone,
    asOf: report.asOf,
    offset: "25",
  });
});
