import type {
  Conversation,
  Label,
  ListedArticle,
  Member,
  SavedReply,
  WorkspaceApi,
} from "./api.ts";
import type { ComposerEditor } from "./composer.tsx";
import type { Draft } from "./drafts.ts";
import type { Outbox } from "./outbox.ts";
import type { StagedFile } from "./staged-files.tsx";
import type { ThreadCache } from "./thread-lines.ts";

export interface ThreadProps {
  api: WorkspaceApi;
  cache: ThreadCache;
  meId: string;
  /** The operator's unsent reply or note here. The inbox keeps it, so it outlives this thread. */
  draft: Draft;
  outbox: Outbox;
  setDraft(draft: Draft): void;
  /**
   * The files the next reply sends. They wait for Send, so the operator can add words to them, and
   * stay with the draft while another conversation is open.
   */
  staged: StagedFile[];
  setStaged(update: (current: StagedFile[]) => StagedFile[]): void;
  members: Member[];
  labels: Label[];
  onLabelAdded(): void;
  replying: string | null;
  /** An owner or admin of a writable workspace: deletes the conversation and anyone's message in it, and
   * writes help articles. */
  isAdmin: boolean;
  setupHint: React.ReactNode;
  emailAvailable: boolean;
  /** The subscription ended: replies are off, except text in the welcome chat. */
  readOnly: boolean;
  suspended: boolean;
  conversationId: string;
  /**
   * The visitor from the list, so an open panel can load beside the messages. Null when the
   * conversation is not in the list, as when a link opened it.
   */
  listedVisitorId: string | null;
  /** The inbox's one editor, which each thread's composer shows in turn. */
  composer: ComposerEditor;
  /** Goes up on every change, so this loads what it has not seen, in order, with no gaps. */
  version: number;
  /** Goes up when this visitor read replies or got a reply email. */
  receiptsVersion(visitorId: string): number;
  savedReplies: SavedReply[];
  /** The articles whose links the composer can insert. */
  articles: ListedArticle[];
  /** Goes up when a bot's suggested reply here changed. */
  draftsVersion: number;
  typingDraft: string | null;
  botTyping: string | null;
  onBack(): void;
  /**
   * Picks the conversation to open after this one closes, and returns what opens it once the close
   * saved.
   */
  nextAfterClose(conversationId: string): () => void;
  onChanged(): void;
  onLoaded(conversation: Conversation): void;
  /** The Inbox shows this thread, and not another page over it. */
  inView: boolean;
  /** The operator opened it with a click, so the caret goes in the reply box. */
  clicked: boolean;
  /**
   * The inbox search's words, when it found this conversation by its messages. Each opening from
   * the search is a new object, so the find bar opens again after the operator closed it.
   */
  find: { words: string } | null;
  onRead(conversationId: string): void;
  onOpenContact(visitorId: string): void;
  onOpenConversation(id: string, status: "open" | "closed"): void;
}
