import { expect, test } from "vitest";
import { earlierLines } from "./earlier.tsx";

const message = (change: object) => ({
  id: "m1",
  side: "visitor" as const,
  authorName: null,
  body: "",
  files: [],
  ...change,
});

test("each message becomes its text, then its files, on the side the live chat puts them", () => {
  const lines = earlierLines({
    id: "c1",
    subject: null,
    startedAt: "2025-03-01T10:00:00.000Z",
    next: null,
    messages: [
      message({ body: "Where is my **order**?" }),
      message({
        id: "m2",
        side: "teammate",
        authorName: "Maya",
        body: "Here it is",
        files: [
          { name: null, size: 10, url: "https://x/i" },
          { name: "invoice.pdf", size: 20, url: "https://x/f" },
        ],
      }),
      message({ id: "m3", side: "bot", authorName: "Helper", body: "  " }),
    ],
  });
  expect(
    lines.map(({ id, fromVisitor, body, attachment, author }) => ({
      id,
      fromVisitor,
      body,
      attachment,
      author,
    })),
  ).toEqual([
    { id: "m1", fromVisitor: true, body: "Where is my **order**?", attachment: null, author: null },
    {
      id: "m2",
      fromVisitor: false,
      body: "Here it is",
      attachment: null,
      author: { id: "teammate:Maya", name: "Maya", pictureUrl: null, bot: false },
    },
    {
      id: "m2:0",
      fromVisitor: false,
      body: "",
      attachment: { type: "image", url: "https://x/i" },
      author: { id: "teammate:Maya", name: "Maya", pictureUrl: null, bot: false },
    },
    {
      id: "m2:1",
      fromVisitor: false,
      body: "",
      attachment: { type: "file", url: "https://x/f", name: "invoice.pdf", size: 20 },
      author: { id: "teammate:Maya", name: "Maya", pictureUrl: null, bot: false },
    },
  ]);
});

test("a teammate with no name has no author line, and a bot's reply shows as a bot's", () => {
  const lines = earlierLines({
    id: "c1",
    subject: "Refund",
    startedAt: "2025-03-01T10:00:00.000Z",
    next: null,
    messages: [
      message({ side: "teammate", body: "Hello" }),
      message({ id: "m2", side: "bot", authorName: "Helper", body: "Hi" }),
    ],
  });
  expect(lines.map((line) => line.author)).toEqual([
    null,
    { id: "bot:Helper", name: "Helper", pictureUrl: null, bot: true },
  ]);
});
