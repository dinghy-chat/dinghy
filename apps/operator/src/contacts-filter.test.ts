import { expect, test } from "vitest";
import { contactFilters } from "./contacts-filter.ts";

test("search, company, plan and an event narrow the same selection", () => {
  const filters = new URLSearchParams(
    contactFilters("everyone", " Maya & Jo ", " Acme ", "Pro", {
      kind: "event",
      name: "report.sent",
    }),
  );
  expect(filters.get("q")).toBe("Maya & Jo");
  expect(filters.get("hasChatted")).toBe("false");
  expect(JSON.parse(filters.get("filter") ?? "")).toEqual({
    all: [
      { field: "attributes.company", op: "contains", value: "Acme" },
      { field: "attributes.plan", op: "contains", value: "Pro" },
      { field: "events.report.sent.lastAt", op: "exists" },
    ],
  });
});

test("the imported view ignores hidden attributes and the full export has no filters", () => {
  const field = { kind: "attribute", name: "plan" } as const;
  const filters = new URLSearchParams(contactFilters("everyone", "", "", "", field));
  expect(JSON.parse(filters.get("filter") ?? "")).toEqual({
    all: [{ field: "attributes.plan", op: "exists" }],
  });
  expect(contactFilters("imported", "Maya", "Acme", "pro", field)).toBe("q=Maya&imported=true");
  expect(contactFilters("chatted", "", "", "", null)).toBe("");
});
