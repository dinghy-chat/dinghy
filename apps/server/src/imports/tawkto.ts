import { z } from "@hono/zod-openapi";
import { CSV_MAX_CHARS } from "./csv.ts";
import {
  type Imported,
  type ImportedFileRef,
  type ImportSource,
  PAGE_MESSAGES_MAX,
  SourceError,
  type Teammate,
} from "./source.ts";
import { tooMuch, unzip } from "./zip.ts";

/** All the exports of one import are read up to this size, unzipped. */
const EXPORTS_MAX_BYTES = 100 * 1024 * 1024;
const CHATS_PER_PAGE = 100;
const ZIP_MAGIC = "PK\u0003\u0004";
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

/** Each file the team chose, an Inbox export ZIP or a JSON file from one, in base64, one per line. */
const TawkCredential = z.object({ exports: z.string().trim().min(1).max(CSV_MAX_CHARS) });
type TawkCredential = z.infer<typeof TawkCredential>;

const FileAttachment = z.object({
  type: z.literal("file"),
  content: z.object({ file: z.object({ url: z.string(), name: z.string().nullish() }) }),
});
const FileData = z.object({ url: z.string(), name: z.string().nullish() });

/** tawk.to's chat, as its REST API's chat.get documents it. https://docs.tawk.to */
const Message = z.object({
  sender: z.object({
    t: z.enum(["a", "v", "s"]),
    n: z.string().nullish(),
    id: z.string().nullish(),
  }),
  type: z.string(),
  msg: z.string().nullish(),
  data: z.unknown().optional(),
  attchs: z.array(z.unknown()).nullish(),
  time: z.coerce.date(),
});
type TawkMessage = z.infer<typeof Message>;

const Chat = z.object({
  id: z.string().min(1),
  status: z.string().nullish(),
  visitor: z
    .object({ id: z.string().nullish(), name: z.string().nullish(), email: z.string().nullish() })
    .nullish(),
  createdOn: z.coerce.date(),
  updatedOn: z.coerce.date().nullish(),
  tags: z.array(z.string()).nullish(),
  messages: z.array(Message),
});
type TawkChat = z.infer<typeof Chat>;

const MESSAGE_TYPES = new Set(["msg", "whisper", "file"]);
/** The message types the visitor saw. A whisper stays a note. */
const PUBLIC_TYPES = new Set(["msg", "file"]);

/** The chats in one JSON file: a chat, a list of them, or either under `data` or `chats`. */
function chatsIn(value: unknown): unknown[] {
  if (Array.isArray(value)) return value.flatMap(chatsIn);
  if (typeof value !== "object" || value === null) return [];
  if (Array.isArray((value as { messages?: unknown }).messages)) return [value];
  const { data, chats } = value as { data?: unknown; chats?: unknown };
  return [...chatsIn(data), ...chatsIn(chats)];
}

/** The JSON files of every export, within one unzipped budget for them all, checked as each inflates. */
function jsonFiles(exports: string): Uint8Array[] {
  let budget = EXPORTS_MAX_BYTES;
  return exports.split(/\s+/).flatMap((part) => {
    if (!BASE64.test(part)) throw new SourceError("Choose the ZIP files from tawk.to's export.");
    const bytes = new Uint8Array(Buffer.from(part, "base64"));
    const isZip = Buffer.from(bytes.subarray(0, 4)).toString("latin1") === ZIP_MAGIC;
    const files = isZip ? unzip(bytes, budget) : [{ name: "export.json", bytes }];
    budget -= files.reduce((sum, file) => sum + file.bytes.byteLength, 0);
    if (budget < 0) throw tooMuch();
    return files
      .filter(({ name }) => name.toLowerCase().endsWith(".json") && !name.startsWith("__MACOSX/"))
      .map(({ bytes: file }) => file);
  });
}

/** Every chat in the exports, once each. A chat in two exports keeps its longer copy. */
function readChats(credential: TawkCredential): TawkChat[] {
  const byId = new Map<string, TawkChat>();
  for (const file of jsonFiles(credential.exports)) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(Buffer.from(file).toString("utf8"));
    } catch {
      throw new SourceError("A file in the export is not JSON.");
    }
    for (const raw of chatsIn(parsed)) {
      const chat = Chat.safeParse(raw);
      if (!chat.success) continue;
      const known = byId.get(chat.data.id);
      if (known === undefined || known.messages.length < chat.data.messages.length) {
        byId.set(chat.data.id, chat.data);
      }
    }
  }
  if (byId.size === 0)
    throw new SourceError("These files hold no tawk.to chats that Dinghy reads.");
  return [...byId.values()];
}

const contactId = (chat: TawkChat) => chat.visitor?.id ?? `chat:${chat.id}`;

function contactItem(chat: TawkChat): Imported {
  return {
    kind: "contact",
    sourceId: contactId(chat),
    email: chat.visitor?.email?.toLowerCase() || null,
    name: chat.visitor?.name || null,
    appUserId: null,
    attributes: {},
    createdAt: null,
  };
}

function conversationItem(chat: TawkChat): Imported {
  return {
    kind: "conversation",
    sourceId: chat.id,
    contactSourceId: contactId(chat),
    participantSourceIds: [],
    visitorVisible: false,
    subject: null,
    labels: chat.tags ?? [],
    startedAt: chat.createdOn,
    endedAt: chat.status === "closed" ? (chat.updatedOn ?? null) : null,
  };
}

function fileRefs(sourceId: string, message: TawkMessage): ImportedFileRef[] {
  const attached = (message.attchs ?? []).flatMap((raw) => {
    const parsed = FileAttachment.safeParse(raw);
    return parsed.success ? [parsed.data.content.file] : [];
  });
  const data = message.type === "file" ? FileData.safeParse(message.data) : null;
  const files = attached.length === 0 && data?.success ? [data.data] : attached;
  return files.map((file, index) => ({
    sourceId: `${sourceId}/file/${index}`,
    name: file.name || new URL(file.url, "https://tawk.to").pathname.split("/").pop() || "file",
    url: file.url,
  }));
}

/** A visitor's, a teammate's or an automated message, or null for an event such as a page view. */
function messageItem(chat: TawkChat, message: TawkMessage, index: number): Imported | null {
  if (!MESSAGE_TYPES.has(message.type)) return null;
  const sourceId = `${chat.id}/${index}`;
  const files = fileRefs(sourceId, message);
  const text = message.msg ?? "";
  if (text.trim() === "" && files.length === 0) return null;
  const { t: by, n: name, id } = message.sender;
  return {
    kind: "message",
    sourceId,
    conversationSourceId: chat.id,
    position: message.time.getTime(),
    side: by === "v" ? "visitor" : by === "a" ? "teammate" : "bot",
    authorName: by === "v" ? (chat.visitor?.name ?? null) : by === "a" ? (name ?? null) : null,
    teammateSourceId: by === "a" ? (id ?? null) : null,
    body: { text },
    note: !PUBLIC_TYPES.has(message.type),
    createdAt: message.time,
    files,
  };
}

function teammatesIn(chats: TawkChat[]): Teammate[] {
  const byId = new Map<string, Teammate>();
  for (const { sender } of chats.flatMap((chat) => chat.messages)) {
    if (sender.t === "a" && sender.id) {
      byId.set(sender.id, { sourceId: sender.id, name: sender.n ?? "", email: null });
    }
  }
  return [...byId.values()];
}

const TawkAt = z.object({ chat: z.number().int().min(0), message: z.number().int().min(0) });

/**
 * tawk.to's Inbox export: ZIP files of JSON chats, read in the chat shape tawk.to documents for its
 * REST API. Visitors, chats with their messages, whispers as notes and files, and tags as labels.
 * The files travel as the credential, so they are sealed and deleted with it.
 */
export const tawktoSource: ImportSource<TawkCredential> = {
  credential: TawkCredential,
  account: () => "file",
  api: () => null,
  async check(credential) {
    const chats = readChats(credential);
    return {
      counts: {
        contacts: new Set(chats.map(contactId)).size,
        conversations: chats.length,
        labels: new Set(chats.flatMap((chat) => chat.tags ?? [])).size,
      },
      sampleAppUserIds: [],
      teammates: teammatesIn(chats),
    };
  },
  async page({ cursor, credential, bring }) {
    const chats = readChats(credential);
    const at = cursor === null ? { chat: 0, message: 0 } : TawkAt.parse(cursor);
    const withMessages = bring.has("conversations");
    const items: Imported[] = [];
    let room = PAGE_MESSAGES_MAX;
    const last = Math.min(chats.length, at.chat + CHATS_PER_PAGE);
    for (let index = at.chat; index < last; index += 1) {
      const chat = chats[index] as TawkChat;
      const from = index === at.chat ? at.message : 0;
      if (from === 0) {
        if (bring.has("contacts") || withMessages) items.push(contactItem(chat));
        if (withMessages) items.push(conversationItem(chat));
        if (bring.has("labels"))
          items.push(...(chat.tags ?? []).map((name) => ({ kind: "label" as const, name })));
      }
      if (!withMessages) continue;
      const taken = chat.messages.slice(from, from + room);
      items.push(
        ...taken.flatMap((message, offset) => messageItem(chat, message, from + offset) ?? []),
      );
      room -= taken.length;
      if (from + taken.length < chat.messages.length) {
        return { items, next: { chat: index, message: from + taken.length } };
      }
      if (room === 0)
        return { items, next: index + 1 < chats.length ? { chat: index + 1, message: 0 } : null };
    }
    return { items, next: last < chats.length ? { chat: last, message: 0 } : null };
  },
};
