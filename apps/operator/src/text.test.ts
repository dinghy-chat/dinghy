import { expect, test } from "vitest";
import { FILE_EXTENSIONS } from "../../../packages/widget/src/compose.ts";
import { t as widgetText } from "../../../packages/widget/src/text.ts";
import { t } from "./text.ts";

test("t fills each {name} in the text", () => {
  expect(t("searchMany", { count: 3 })).toBe("3 conversations match.");
  expect(t("noMatchSearch", { query: "refund" })).toBe("No conversation matches “refund”.");
});

test("t shows a value as it is, even with $ patterns or a placeholder in it", () => {
  expect(t("isReplying", { names: "R$$D" })).toBe("R$$D has this conversation open");
  expect(t("mobileChartDay", { day: "{chats}", chats: "3" })).toBe("{chats} · 3");
});

test("both apps name every type a file may have when they refuse one", () => {
  for (const extension of FILE_EXTENSIONS) {
    const word = new RegExp(`\\b${extension.toUpperCase()}\\b`);
    expect(t("fileWrongType")).toMatch(word);
    expect(widgetText("fileWrongType")).toMatch(word);
  }
});
