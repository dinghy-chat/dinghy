import { readdirSync, readFileSync } from "node:fs";
import { Marked } from "marked";
import { expect, test } from "vitest";
import { HOME } from "../site/build-docs.ts";

const read = (page: string) => readFileSync(`site/content/${page}.md`, "utf8");
const index = read("compare/index");
const vendors = readdirSync("site/content/switch")
  .filter((name) => name.endsWith(".md") && name !== "index.md")
  .map((name) => name.slice(0, -3));

test("each switching guide is reachable before the price table and describes the import on its card", () => {
  const links = index.slice(0, index.indexOf("| Product |"));
  const guides = read("switch/index");
  expect(guides).toMatch(/<!-- pages -->[\s\S]+## How to switch/);
  for (const vendor of vendors) {
    expect(links).toContain(`](/compare/${vendor})`);
    expect(read(`compare/${vendor}`)).toContain(`](/switch/${vendor})`);
    expect(read(`switch/${vendor}`)).toMatch(/^card: .*\b(?:token|key|ZIP|CSV|App ID)\b/im);
  }
});

test("the team picker follows the static price columns and leaves each plan limit in the table", () => {
  const html = new Marked().parse(index, { async: false });
  expect(html).toMatch(
    /<div data-team-size hidden>\s*<label for="price-team">Team size<\/label>\s*<select id="price-team">/,
  );
  expect(html).toMatch(/<\/select>\s*<\/div>\s*<table>/);
  const sizes = [...html.matchAll(/<option value="\d+">([^<]+)<\/option>/g)].map((m) => m[1]);
  const headers = [...html.matchAll(/<th>([^<]+)<\/th>/g)].map((m) => m[1]);
  expect(sizes).toEqual(["All sizes", "1 person", "3 people", "5 people"]);
  expect(headers).toEqual(["Product", ...sizes.slice(1), "Plan limits"]);
  const rows = [...html.matchAll(/<tr>([\s\S]*?)<\/tr>/g)].slice(1);
  expect(rows.length).toBeGreaterThanOrEqual(11);
  for (const [, row] of rows) {
    const cells = [...(row ?? "").matchAll(/<td>(.*?)<\/td>/g)].map((m) => m[1]);
    expect(cells).toHaveLength(5);
    for (const price of cells.slice(1, 4)) expect(price).toMatch(/^\$\d/);
    expect(cells[4]).toBeTruthy();
  }
});

test("Intercom team totals and savings use the same annual offer, list and monthly rates", () => {
  const pricing = read("compare/intercom-pricing");
  const comparison = read("compare/intercom");
  expect(pricing).toContain("| Essential | $19 | $29 | $39 |");
  const totals: string[] = [];
  for (const seats of [1, 3, 5]) {
    const offer = 19 * seats;
    const list = 29 * seats;
    const monthly = 39 * seats;
    expect(pricing).toContain(`| ${seats} | $${offer} | $${list} | $${monthly} |`);
    const team = seats === 1 ? "1 person" : `${seats} people`;
    expect(comparison).toContain(`| ${team} | $9 | $${offer} to $${list} | $${monthly} |`);
    totals.push(`$${offer} to $${monthly}`);
  }
  expect(index).toContain(`| Intercom Essential | ${totals.join(" | ")} |`);
  expect(comparison).toContain("$48 to $78 less");
  expect(comparison).toContain("$108 less");
});

test("each Tidio annual price includes its monthly equivalent rounded to cents", () => {
  const pricing = read("compare/tidio-pricing");
  const rates = [...pricing.matchAll(/\$([\d,]+) a year \(\$([\d.]+) a month\)/g)];
  expect(rates).toHaveLength(13);
  for (const [, annual = "", monthly] of rates) {
    expect(monthly).toBe((Number(annual.replaceAll(",", "")) / 12).toFixed(2));
  }
});

test("the three-person example and home page use the same rates as the comparison", () => {
  const example = read("blog/live-chat-cost-small-team");
  const prices = read("compare/intercom-pricing").match(
    /\| Essential \| \$(\d+) \| \$(\d+) \| \$(\d+) \|/,
  );
  const [offer, list, monthly] = (prices?.slice(1) ?? []).map((seat) => Number(seat) * 3);
  expect(example).toContain(`| Intercom Essential | $${offer} to $${monthly} |`);
  expect(HOME).toContain(`Intercom</span><i><b>$${list}</b></i>`);
  expect(example).toContain("| tawk.to | $0 | $29 to $39 |");
  expect(example).toContain("$690 for a year ($57.50 a month)");
});

test("the text of each comparison explains every price beside its title", () => {
  const priced = vendors.filter((vendor) => /^prices: /m.test(read(`compare/${vendor}`)));
  expect(priced.length).toBeGreaterThanOrEqual(12);
  for (const vendor of priced) {
    const page = read(`compare/${vendor}`);
    const amounts = (text: string) => text.match(/\$\d[\d,]*(?:\.\d+)?/g) ?? [];
    const explained = amounts(page.split("\n---\n").slice(1).join("\n"));
    const prices = amounts(page.match(/^prices: (.+)$/m)?.[1] ?? "");
    expect(prices.length, vendor).toBeGreaterThan(0);
    for (const amount of prices) expect(explained, vendor).toContain(amount);
  }
});

test("the homepage's bars are as long as their prices", () => {
  const css = readFileSync("site/styles/pricing.css", "utf8");
  const bars = [...HOME.matchAll(/<li class="bar-(\w+)">.*?\$(\d+)/g)];
  expect(bars).toHaveLength(7);
  const longest = Math.max(...bars.map(([, , price]) => Number(price)));
  for (const [, name, price] of bars) {
    const share = css.match(new RegExp(`\\.bar-${name} \\{ --share: ([\\d.]+)%`))?.[1];
    expect(Number(share), name).toBeCloseTo((Number(price) / longest) * 100, 1);
  }
});
