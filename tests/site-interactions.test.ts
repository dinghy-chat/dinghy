import { expect, test } from "vitest";

const mathPath = "../site/public/js/tool-math.js";
const resultsPath = "../site/public/js/tool-results.js";
const { queryNumber, parseQuery, slaLadder, staffing } = await import(mathPath);
const { TOOLS } = await import(resultsPath);

test.each([
  ["day", 86.4],
  ["week", 604.8],
  ["month", 2629.8],
  ["year", 31_557.6],
] as const)("the exact SLA allowance for a %s has no time to spare", (period, limit) => {
  for (const [index, seconds] of [
    [2, limit],
    [3, limit / 2],
  ] as const) {
    expect(slaLadder(seconds, period)[index]).toMatchObject({ isMet: true, marginSeconds: 0 });
    expect(slaLadder(seconds + 0.0001, period)[index].isMet).toBe(false);
  }
});

test("weekly SLA allowances also work in minutes", () => {
  expect(slaLadder(1.008 * 60, "week")[4]).toEqual({ level: 99.99, isMet: true, marginSeconds: 0 });
});

test.each(["99.999999999", "1e-20", "1234567890123", ".5", "-0"])(
  "a shared calculator link restores %s",
  (input) => {
    const query = new URLSearchParams({ value: queryNumber(input) });
    const parsed = parseQuery(query.toString(), { value: "number" });
    expect(Number(parsed.value)).toBe(Number(input) || 0);
  },
);

test("only perfect uptime claims zero downtime", () => {
  for (const uptime of [99.9999999, 99.999999999]) {
    const result = TOOLS.uptime({ uptime });
    expect(result.summary).toMatch(`${uptime}% uptime allows under 0.1 s`);
    expect(result.out.downShare).toBe("under 0.000001%");
  }
  expect(TOOLS.uptime({ uptime: 100 }).out.downShare).toBe("0%");
});

test("NPS scores that round to zero have no sign in the result or the copy", () => {
  for (const promoters of [0, 1]) {
    const result = TOOLS.nps({ promoters, passives: 10_000, detractors: 1 - promoters });
    expect(result.out.score).toBe("0");
    expect(result.summary).toMatch(/^NPS 0 from /);
  }
});

test("the staffing link preserves short handle times and omits zero", () => {
  const values = { wrapUp: 0, conversations: 300 };
  const { links } = TOOLS.aht({ ...values, chat: 1 });
  const query = new URLSearchParams(links);
  const input = parseQuery(query.toString(), { handleMinutes: "number" });
  expect(Number(input.handleMinutes)).toBe(1 / 300);
  expect(TOOLS.aht({ ...values, chat: 0 }).links).toBeNull();
});

test("staffing rejects excessive chat slots before computing wait times", () => {
  const load = {
    perHour: 20,
    handleMinutes: 10,
    targetSeconds: 60,
    targetPercent: 80,
    shrinkagePercent: 30,
  };
  expect(staffing({ ...load, concurrency: 20 })).toMatchObject({ agents: 1 });
  expect(staffing({ ...load, concurrency: 21 })).toBeNull();
});
