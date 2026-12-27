import { setImmediate } from "node:timers/promises";
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { Root } from "./chat.tsx";
import {
  CONTEXT_VERSION,
  type SavedAppearance,
  type WidgetContext,
  withDefaults,
} from "./shared.ts";
import { setLanguage } from "./text.ts";

// Node has no DOM. Keep the controls Preact creates so tests can type and submit during a request.
class Control extends EventTarget {
  tag: string;
  data: string;
  value = "";
  style = {};
  attrs: Record<string, string> = {};
  parentNode: Control | null = null;
  constructor(tag: string, data = "") {
    super();
    this.tag = tag;
    this.data = data;
  }
  insertBefore(child: Control) {
    child.parentNode = this;
  }
  remove() {
    this.parentNode = null;
  }
  setAttribute(name: string, value: string) {
    this.attrs[name] = String(value);
  }
  removeAttribute(name: string) {
    delete this.attrs[name];
  }
  contains() {
    return false;
  }
  querySelector() {
    return null;
  }
  focus() {}
}

let mount: HTMLElement;
let controls: Control[];
let context: WidgetContext;
const settle = () => act(() => setImmediate());
const control = (tag: string, attr?: string, value?: string) => {
  const found = controls.findLast((one) => one.tag === tag && (!attr || one.attrs[attr] === value));
  if (!found) throw new Error(`Missing ${tag} ${attr}=${value}`);
  return found;
};
const fire = (field: Control, type: string, value = "") =>
  act(() => {
    field.value = value;
    field.dispatchEvent(new Event(type));
  });

beforeEach(() => {
  controls = [];
  const create = (tag: string, data = "") => {
    const field = new Control(tag, data);
    controls.push(field);
    return field;
  };
  vi.stubGlobal(
    "document",
    Object.assign(new EventTarget(), {
      title: "Test",
      visibilityState: "visible",
      createElementNS: (_namespace: string, tag: string) => create(tag),
      createTextNode: (text: string) => create("#text", text),
    }),
  );
  vi.stubGlobal("window", {});
  vi.stubGlobal("location", new URL("https://example.com/"));
  vi.stubGlobal("history", {});
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  vi.stubGlobal("requestAnimationFrame", () => {});
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("addEventListener", () => {});
  vi.stubGlobal("removeEventListener", () => {});
  vi.stubGlobal("localStorage", { getItem: () => null });
  vi.stubGlobal("sessionStorage", { getItem: () => null });
  mount = create("main") as unknown as HTMLElement;
  context = {
    version: CONTEXT_VERSION,
    base: "https://chat.example/widget/",
    publicKey: "wk_test",
    shadow: { host: create("host"), querySelector: () => null } as unknown as ShadowRoot,
    identity: null,
    hostToken: null,
    pageContext: null,
    appearance: Promise.resolve(withDefaults({ mascot: false, language: "en" })),
    attribute: () => undefined,
    listeners: {},
    nudge() {},
    state: {
      ready: false,
      open: false,
      unread: 0,
      conversation: false,
      visitorId: null,
      nudging: false,
    },
  };
});

afterEach(async () => {
  await act(() => render(null, mount));
  setLanguage("en", {});
  vi.unstubAllGlobals();
});

const visitor = {
  visitorId: "v",
  hasEmail: false,
  chatted: true,
  openConversation: true,
  unread: 0,
  lastReadSeq: "0",
  readCursor: "1.0",
};
const online = {
  online: true,
  members: [],
  canEmail: true,
  emailReplies: false,
  replySeconds: null,
};

async function start(
  answer: (path: string, init: RequestInit) => Response | Promise<Response> | undefined,
) {
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname.split("/").at(-1) ?? "";
    const response = answer(path, init);
    if (response) return response;
    if (path === "me") return Response.json(visitor);
    if (path === "presence") return Response.json(online);
    if (path === "stream") return new Response(new ReadableStream());
    return Response.json({ outboundMessages: [] });
  });
  await act(() => render(h(Root, { context }), mount));
  await settle();
  await settle();
}

test("restoring an open chat checks the visitor once", async () => {
  vi.stubGlobal("sessionStorage", {
    getItem: (key: string) => (key.startsWith("dinghy:open:") ? "1" : null),
  });
  context.identity = "token";
  const asks = vi.fn();
  await start((path) => {
    if (path === "me") asks();
  });
  expect(context.state.open).toBe(true);
  expect(asks).toHaveBeenCalledOnce();
});

test("page campaigns wait for the language and ignore a previous visitor's answer", async () => {
  const appearance = Promise.withResolvers<SavedAppearance>();
  context.appearance = appearance.promise;
  context.pages = ["welcome"];
  const received = vi.fn();
  context.listeners["message:received"] = new Set([received]);
  const shows: string[] = [];
  const old = Promise.withResolvers<Response>();
  const current = Promise.withResolvers<Response>();
  await start((path, init) => {
    if (path !== "show") return;
    shows.push(JSON.parse(String(init.body)).language);
    return shows.length === 1 ? old.promise : current.promise;
  });
  expect(shows).toEqual([]);
  appearance.resolve(withDefaults({ language: "fr" }));
  await settle();
  await act(() => context.chat?.outbound());
  expect(shows).toEqual(["fr"]);
  context.identity = "another";
  await act(() => context.chat?.session());
  await act(() => context.chat?.outbound());
  expect(shows).toEqual(["fr", "fr"]);
  const card = (body: string) =>
    Response.json({ outboundMessage: { id: "welcome", body, show: "badge", buttons: [] } });
  old.resolve(card("Old"));
  current.resolve(card("New"));
  await settle();
  expect(received).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ body: "New" }));
});

test("a previous panel's failed presence request cannot remove the online team", async () => {
  const old = Promise.withResolvers<Response>();
  let asked = 0;
  context.wanted = [undefined];
  await start((path) => {
    if (path === "presence" && ++asked === 1) return old.promise;
  });
  await act(() => context.chat?.close());
  await act(() => context.chat?.open(undefined));
  await settle();
  expect(asked).toBe(2);
  expect(control("small").attrs.title).toBe("Online");
  old.reject(new TypeError("disconnected"));
  await settle();
  expect(control("small").attrs.title).toBe("Online");
});

test("the address confirmed is the only one submitted while the save waits", async () => {
  vi.stubGlobal("localStorage", { getItem: () => "token" });
  context.wanted = [undefined];
  const saving = Promise.withResolvers<Response>();
  const addresses: string[] = [];
  await start((path, init) => {
    if (path === "me" && init.method === "PATCH") {
      addresses.push(JSON.parse(String(init.body)).email);
      return saving.promise;
    }
  });
  const field = control("input", "type", "email");
  const form = control("form", "class", "card");
  await fire(field, "input", "one@example.com");
  await fire(form, "submit");
  await fire(field, "input", "two@example.com");
  await fire(form, "submit");
  saving.resolve(Response.json(visitor));
  await settle();
  expect(addresses).toEqual(["one@example.com"]);
  expect(
    controls.filter((one) => one.tag === "#text" && one.data.includes("@")).map((one) => one.data),
  ).toEqual(["one@example.com"]);
});

test("quick messages wait for the previous send and continue after a refusal", async () => {
  context.identity = "token";
  context.wanted = [undefined];
  const first = Promise.withResolvers<Response>();
  const posted: string[] = [];
  const refused = () => Response.json({ error: { code: "blocked" } }, { status: 403 });
  await start((path, init) => {
    if (path === "messages") {
      posted.push(JSON.parse(String(init.body)).body);
      return posted.length === 1 ? first.promise : refused();
    }
  });
  for (const body of ["One", "Two"]) {
    await fire(control("textarea"), "input", body);
    await fire(control("form", "class", "compose"), "submit");
  }
  await settle();
  expect(posted).toEqual(["One"]);
  first.resolve(refused());
  await settle();
  expect(posted).toEqual(["One", "Two"]);
});

test("a send answer cannot reopen a conversation closed later on the stream", async () => {
  context.identity = "token";
  context.wanted = [undefined];
  const sent = Promise.withResolvers<Response>();
  const stream = new TextEncoderStream();
  const writer = stream.writable.getWriter();
  let clientId = "";
  await start((path, init) => {
    if (path === "stream") return new Response(stream.readable);
    if (path === "messages") {
      clientId = JSON.parse(String(init.body)).clientId;
      return sent.promise;
    }
  });
  await writer.write('event: ready\ndata: {"cursor":"1.0"}\n\n');
  await settle();
  expect(context.state.conversation).toBe(true);
  await fire(control("textarea"), "input", "Hi");
  await fire(control("form", "class", "compose"), "submit");
  expect(clientId).not.toBe("");
  const message = {
    clientId,
    id: "m",
    seq: "1",
    kind: "text",
    body: "Hi",
    fromVisitor: true,
    authorId: null,
    outboundId: null,
  };
  const closed = {
    ...message,
    clientId: null,
    id: "end",
    seq: "2",
    kind: "closed",
    body: null,
    fromVisitor: false,
  };
  await act(async () => {
    for (const one of [message, closed])
      await writer.write(`event: message\nid: 1.${one.seq}\ndata: ${JSON.stringify(one)}\n\n`);
    await setImmediate();
  });
  expect(context.state.conversation).toBe(false);
  sent.resolve(Response.json(message));
  await settle();
  expect(context.state.conversation).toBe(false);
});

test("the header keeps a full initial for a member without a picture", async () => {
  context.wanted = [undefined];
  context.appearance = Promise.resolve(
    withDefaults({
      language: "en",
      mascot: false,
      headerFaces: "chosen",
      faces: [{ id: "op", name: "😀 Sam", pictureUrl: null }],
    }),
  );
  await start(() => undefined);
  expect(controls.some((one) => one.data === "😀")).toBe(true);
});

test("help limits searches to the 200 characters the server accepts", async () => {
  context.wanted = [undefined];
  context.appearance = Promise.resolve(
    withDefaults({ language: "en", mascot: false, hasArticles: true }),
  );
  await start(() => undefined);
  await fire(control("button", "aria-label", "Help articles"), "click");
  expect(control("input", "type", "search").attrs.maxLength).toBe("200");
});
