import type { LinkCard } from "../../operator/src/link-preview.ts";

export type Session = {
  origin: string;
  session: string;
  operator: { id: string; name: string };
  workspace: { id: string; name: string };
};

export type Workspace = {
  workspaceId: string;
  role: "owner" | "admin" | "member";
  name: string;
  logoUrl: string | null;
  active: boolean;
  waiting?: boolean;
  readOnly: boolean;
  suspended: boolean;
  botsPaused?: boolean;
  botsPausedBy?: string | null;
  /** The contact details the team put first, in order. A server before pins sends none. */
  pinnedDetails?: string[];
  trial?: { endsAt?: string; emailsWaitUntil: string | null };
  /** This operator is the workspace's only owner. */
  soleOwner: boolean;
  /** For an only owner: who becomes the owner when they delete their account. Null when nobody. */
  heir: string | null;
};

/** A message's image. `previewUrl` is a small copy to draw. An image or a server before 0.93 has none. */
export type ShownImage = { url: string; previewUrl?: string; width: number; height: number };

export type Quote = {
  id: string | null;
  authorName: string | null;
  fromVisitor: boolean;
  text: string;
  hasImage: boolean;
  /** Missing from a server older than 0.86. */
  image?: ShownImage | null;
};

export type ReplyReceipts = {
  readSeq: string;
  emails: { fromSeq: string; toSeq: string; sent: boolean }[];
  notEmailed: string[];
};

export type Me = {
  billing?: boolean;
  contact?: string | null;
  removalCompletesAt?: string | null;
  id: string;
  name: string;
  email: string;
  pictureUrl: string | null;
  away: boolean;
  workspaces: Workspace[];
  /** How the account's delete is confirmed: by a link sent to it, or at once by typing its email. */
  deleteConfirmation: "email" | "typed";
};

type Handler =
  | { kind: "bot"; apiKeyId: string; name: string }
  | { kind: "person"; operatorId: string; name: string; since: string }
  | { kind: "team"; since: string }
  | null;

/** A search result, with how many messages and notes hold the words. */
export type FoundConversation = Conversation & { matchCount: number };

export type Conversation = {
  id: string;
  /** Cursor for the server's Longest wait order, including chats that are not waiting. */
  queueAt?: string;
  waitingSince?: string;
  status: "open" | "closed";
  updatedAt: string;
  subject?: string | null;
  hasReadyDraft?: boolean;
  /** Dinghy Cloud's support chat, which takes text while the workspace is read-only. */
  welcome?: boolean;
  assigneeOperatorId: string | null;
  bot?: { apiKeyId: string; name: string } | null;
  visitor: {
    attributes?: Record<string, unknown> | null;
    id: string;
    name: string | null;
    email: string | null;
    userId: string | null;
    country: string | null;
    timeZone: string | null;
    /** The widget's language. */
    locale: string | null;
    pictureUrl: string | null;
  };
  lastMessage: {
    body: string | null;
    kind: "text" | "image" | "file";
    fromVisitor: boolean;
    createdAt: string;
  } | null;
  handler: Handler;
  unread: boolean;
  snooze: Snooze | null;
  labelIds: string[];
};

/** With no time, the snooze ends when the visitor writes. */
export type Snooze = { until: string | null };

/** A reply that a bot in draft mode wrote. No visitor has seen it. */
export type SuggestedReply = {
  id: string;
  conversationId: string;
  authorName: string;
  body: string;
  /** `stale`: a visitor message or public operator reply followed the suggestion. */
  status: "open" | "stale" | "sent" | "discarded" | "replaced";
  createdAt: string;
  /** It is open, and its bot rewrites drafts. */
  canAskToChange: boolean;
  changeRequest: ChangeRequest | null;
};

/** An operator's "Ask to change" on a draft, which its bot answers with a new one. */
export type ChangeRequest = {
  id: string;
  instruction: string;
  createdAt: string;
};

/** One change to many conversations, which the server makes one by one. */
export type BulkAction =
  | { action: "close" | "mark_read" | "delete" }
  | { action: "assign"; operatorId: string | null }
  | { action: "label"; labelId: string };

/** What the server says as it happens and stores nowhere. */
export type LiveNotice =
  | { kind: "typing"; conversationId: string; draft: string }
  | { kind: "bot_typing"; conversationId: string; name: string; typing: boolean }
  | { kind: "receipts"; visitorId: string };

export type Message = {
  id: string;
  conversationId: string;
  seq: string;
  kind: "text" | "image" | "file" | "closed" | "reopened" | "note";
  fromVisitor: boolean;
  authorOperatorId: string | null;
  authorApiKeyId: string | null;
  authorName: string | null;
  clientId: string;
  body: string | null;
  attachment: MessageAttachment;
  replyTo: Quote | null;
  /** The card of a reply's first link. A message that a key or a bot wrote has none. */
  link?: LinkCard | null;
  editedAt: string | null;
  readAt: string | null;
  mentions: string[];
  /** How the visitor rated the chat, on its `closed` line. A server before 0.88 sends none. */
  rating?: "good" | "bad" | null;
  createdAt: string;
  deleted: boolean;
  via: "api" | "mcp" | "draft" | "email" | null;
  /** The address a visitor's email came from, when it is not theirs. */
  fromAddress?: string | null;
};

export type MessageAttachment =
  | ({ type: "image"; removed?: never } & ShownImage)
  | { type: "file"; url: string; name: string; size: number; removed?: never }
  | { type: "image" | "file"; removed: true }
  | null;

export type PhotoUpload = {
  uri: string;
  mimeType: string;
};

/** A file to send. An image has no name: the server shows it in the chat, not as a download. */
export type FileUpload = PhotoUpload & { name?: string };

export type Thread = {
  conversation: Conversation;
  /** The newest messages with no gap between them, oldest first. */
  messages: Message[];
  /** Older messages exist above these. */
  hasMore: boolean;
  /** Every change up to this cursor is in, or belongs to an older message that has not loaded. */
  sync?: { cursor: string; resync: boolean };
  /** When these messages' attachment addresses were made. */
  refreshedAt?: number | undefined;
  visitorOnline: boolean | null;
  receipts: ReplyReceipts;
};

/** A load's answer: what changed after a cursor, or messages that replace the loaded ones. */
export type ThreadUpdate = Thread & { startsOver: boolean };

export type OlderPage = Pick<Thread, "messages" | "hasMore">;

/** Where the messages above the loaded ones stand. */
export type Older = "ready" | "loading" | "failed" | "done";

export type Member = {
  id: string;
  name: string;
  email: string;
  role: "owner" | "admin" | "member";
  pictureUrl: string | null;
};

export type SavedReply = {
  id: string;
  shortcut: string;
  body: string;
  updatedAt: string;
};

/** A help article that visitors can open. */
export type HelpArticle = {
  id: string;
  title: string;
  /** Its language, such as `en` or `pt-br`. */
  locale: string;
  url: string;
};

export type LabelColor =
  "gray" | "red" | "orange" | "yellow" | "green" | "teal" | "blue" | "purple";

export type Label = { id: string; name: string; color: LabelColor };

export type PushProvider = "apns" | "fcm";

export type AlertScope = "all" | "mine" | "mentions";

/** One of the operator's own alert choices. */
export type AlertChange =
  { email: boolean } | { scope: AlertScope } | { pauseAway: boolean } | { productUpdates: boolean };

export type AlertSettings = {
  email: boolean;
  productUpdates?: boolean;
  /** Both are missing from a server older than 0.87. */
  scope?: AlertScope;
  pauseAway?: boolean;
  emailAvailable: boolean;
  pushKey: string | null;
  nativePushProviders?: PushProvider[];
};

export type NotificationRoute = {
  workspaceId?: string;
  conversationId?: string;
  url?: string;
};
