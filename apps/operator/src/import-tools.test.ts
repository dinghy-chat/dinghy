import { expect, test } from "vitest";
import { importTool, offeredKinds } from "./import-tools.ts";

const toolOf = (id: string) => {
  const tool = importTool(id);
  if (tool === undefined) throw new Error(`no tool ${id}`);
  return tool;
};

test("every kind a tool brings is offered, even when Check could not count it", () => {
  for (const id of ["zendesk", "gorgias", "livechat", "chatwoot", "drift", "freshdesk"]) {
    const tool = toolOf(id);
    expect(offeredKinds(tool, { token: "key" })).toEqual(tool.kinds);
  }
});

test("a kind that comes from a file of its own needs that file", () => {
  const csv = toolOf("csv");
  expect(offeredKinds(csv, { contacts: "email\na@example.com" })).toEqual(["contacts"]);
  expect(offeredKinds(csv, { contacts: "x", savedReplies: "y" })).toEqual([
    "contacts",
    "savedReplies",
  ]);
});
