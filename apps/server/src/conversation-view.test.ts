import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { expect, test } from "vitest";
import type { ConversationRow } from "./conversation-rows.ts";
import { conversationView } from "./inbox.ts";

const ROW: ConversationRow = {
  id: "0197a000-0000-7000-8000-000000000001",
  status: "open",
  updatedAt: new Date(0),
  assigneeOperatorId: null,
  startedPage: null,
  startedBy: "visitor",
  welcome: false,
  visitorId: "0197a000-0000-7000-8000-000000000002",
  visitorBlockedAt: null,
  visitorEmail: null,
  visitorUserId: null,
  visitorName: null,
  visitorAttributes: null,
  visitorPageContext: { plan: "pro" },
  visitorDevice: null,
  visitorLastPage: null,
  visitorLastSeenAt: null,
  visitorCountry: null,
  visitorTimeZone: null,
  visitorLocale: null,
  visitorIsTest: false,
  humanSince: null,
  assigneeName: null,
  botKey: null,
  snooze: null,
  labelIds: [],
};

test("a page context that breaks a limit reads as none", () => {
  expect(conversationView(ROW, null).pageContext).toEqual({ plan: "pro" });
  const broken = { ...ROW, visitorPageContext: { plan: ["pro"] } };
  expect(conversationView(broken, null).pageContext).toBeNull();
});

test("a listed conversation leaves nothing in memory", () => {
  setFlagsFromString("--expose-gc");
  const collect = runInNewContext("gc") as () => void;
  const heapAfter = (rows: number) => {
    for (let index = 0; index < rows; index++) conversationView(ROW, null);
    collect();
    return process.memoryUsage().heapUsed;
  };
  const before = heapAfter(1_000);
  // A schema made for each row kept about 900 bytes of it.
  expect((heapAfter(10_000) - before) / 10_000).toBeLessThan(100);
});
