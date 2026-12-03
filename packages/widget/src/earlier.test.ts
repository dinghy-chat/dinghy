import { expect, test } from "vitest";
import { earlierLines, readPages } from "./earlier.tsx";

const message = (change: object) => ({
  id: "m1",
  side: "visitor" as const,
  authorName: null,
  body: "",
  files: [],
  ...change,
});

test("each message becomes its text, then its files, on the side the live chat puts them", () => {
  const lines = earlierLines([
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
  ]);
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
  const lines = earlierLines([
    message({ side: "teammate", body: "Hello" }),
    message({ id: "m2", side: "bot", authorName: "Helper", body: "Hi" }),
  ]);
  expect(lines.map((line) => line.author)).toEqual([
    null,
    { id: "bot:Helper", name: "Helper", pictureUrl: null, bot: true },
  ]);
});

test("reading again for new file links keeps every page the visitor loaded, with new links", async () => {
  let signature = 0;
  const asked: (string | null)[] = [];
  const client = {
    earlierPage: async (_token: string, _id: string, after: string | null) => {
      asked.push(after);
      signature += 1;
      const page = after === null ? 1 : Number(after) + 1;
      const files = [{ name: "a.pdf", size: 1, url: `https://x/${page}?s=${signature}` }];
      return {
        messages: [message({ id: `m${page}`, files })],
        next: page < 3 ? String(page) : null,
      };
    },
  };
  const first = await readPages(client, "token", "c1", 2);
  expect(first.pages).toBe(2);
  expect(first.next).toBe("2");
  const again = await readPages(client, "token", "c1", first.pages);
  expect(again.messages.map((one) => one.id)).toEqual(["m1", "m2"]);
  expect(again.messages.map((one) => one.files[0]?.url)).toEqual([
    "https://x/1?s=3",
    "https://x/2?s=4",
  ]);
  expect(again.next).toBe("2");
  expect(asked).toEqual([null, "1", null, "1"]);
  expect((await readPages(client, "token", "c1", 9)).pages).toBe(3);
});
