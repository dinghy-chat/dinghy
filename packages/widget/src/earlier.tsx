/** @jsxImportSource preact */
import { useEffect, useRef, useState } from "preact/hooks";
import type { Client, EarlierConversation, EarlierMessage, EarlierPage } from "./client.ts";
import { REFRESH_LIMIT_MS } from "./compose.ts";
import { ChatLine, type Line, startsRun } from "./panel.tsx";
import { language, t } from "./text.ts";

/** One message's lines: its text, then each file, on the side the live chat puts them. */
function messageLines(message: EarlierMessage): Line[] {
  const { id, side, authorName } = message;
  const base = {
    seq: null,
    fromVisitor: side === "visitor",
    author:
      side === "visitor" || authorName === null
        ? null
        : { id: `${side}:${authorName}`, name: authorName, pictureUrl: null, bot: side === "bot" },
    status: "sent",
  } as const;
  const text: Line[] = message.body.trim()
    ? [{ ...base, id, body: message.body, attachment: null }]
    : [];
  return text.concat(
    message.files.map(({ name, size, url }, index) => ({
      ...base,
      id: `${id}:${index}`,
      body: "",
      attachment: name === null ? { type: "image", url } : { type: "file", url, name, size },
    })),
  );
}

export const earlierLines = (messages: EarlierMessage[]): Line[] => messages.flatMap(messageLines);

/** The messages of an earlier conversation the visitor opened, and how many pages they fill. */
interface Loaded extends EarlierPage {
  pages: number;
}

/**
 * The first `count` pages of a conversation, read again in a row so their file links are new.
 * Stops early at the last page.
 */
export async function readPages(
  client: Pick<Client, "earlierPage">,
  token: string,
  id: string,
  count: number,
): Promise<Loaded> {
  const loaded: Loaded = { messages: [], next: null, pages: 0 };
  do {
    const page = await client.earlierPage(token, id, loaded.next);
    loaded.messages = loaded.messages.concat(page.messages);
    loaded.next = page.next;
    loaded.pages += 1;
  } while (loaded.pages < count && loaded.next !== null);
  return loaded;
}

/**
 * Lists the conversations once, when the chat first opens for a visitor the host site signed in.
 * A conversation's messages load when the visitor opens it, and its loaded pages load again for new
 * file links once they expire.
 */
export function useEarlier(client: Client, token: string | null, wanted: boolean) {
  const [conversations, setConversations] = useState<EarlierConversation[]>([]);
  const [threads, setThreads] = useState<Record<string, Loaded>>({});
  const asked = useRef(false);
  const lastRefresh = useRef(0);
  useEffect(() => {
    if (!wanted || token === null || asked.current) return;
    asked.current = true;
    client.earlier(token).then(setConversations, () => {
      asked.current = false;
    });
  }, [client, token, wanted]);
  const load = (id: string, count: number) => {
    if (token === null) return;
    readPages(client, token, id, count).then(
      (loaded) => setThreads((all) => ({ ...all, [id]: loaded })),
      () => {},
    );
  };
  const open = (id: string) => {
    if (threads[id] === undefined) load(id, 1);
  };
  const more = (id: string) => {
    const thread = threads[id];
    if (token === null || thread?.next == null) return;
    const after = thread.next;
    client.earlierPage(token, id, after).then(
      (page) =>
        setThreads((all) => {
          const current = all[id];
          if (current?.next !== after) return all;
          const messages = current.messages.concat(page.messages);
          return { ...all, [id]: { messages, next: page.next, pages: current.pages + 1 } };
        }),
      () => {},
    );
  };
  const refresh = (id: string) => {
    const thread = threads[id];
    if (thread === undefined || Date.now() - lastRefresh.current < REFRESH_LIMIT_MS) return;
    lastRefresh.current = Date.now();
    load(id, thread.pages);
  };
  return { conversations, threads, open, more, refresh };
}

const noop = () => {};

const openImage = (line: Line) => {
  if (line.attachment) window.open(line.attachment.url, "_blank", "noopener");
};

interface ThreadActions {
  onOpen(id: string): void;
  onExpired(id: string): void;
  onMore(id: string): void;
}

function Thread({
  conversation,
  loaded,
  onOpen,
  onExpired,
  onMore,
}: ThreadActions & { conversation: EarlierConversation; loaded: Loaded | undefined }) {
  const { id } = conversation;
  const lines = earlierLines(loaded?.messages ?? []);
  const date = new Date(conversation.startedAt).toLocaleDateString(language(), {
    dateStyle: "medium",
  });
  return (
    <details
      class="past"
      onToggle={(event) => {
        if (event.currentTarget.open) onOpen(id);
      }}
    >
      <summary>
        {conversation.subject !== null && <b>{conversation.subject} · </b>}
        <time dateTime={conversation.startedAt}>{date}</time>
      </summary>
      <div>
        {lines.map((line, index) => {
          const previous = lines[index - 1];
          const showAuthor = startsRun(line, previous);
          const newTurn = line.fromVisitor !== previous?.fromVisitor || showAuthor;
          return (
            <div class={newTurn ? "entry turn" : "entry"} key={line.id}>
              <ChatLine
                line={line}
                showAuthor={showAuthor}
                onView={() => openImage(line)}
                onUploadError={() => onExpired(id)}
                onRetry={noop}
              />
            </div>
          );
        })}
        {loaded?.next != null && (
          <button type="button" class="more" onClick={() => onMore(id)}>
            {t("earlierMore")}
          </button>
        )}
      </div>
    </details>
  );
}

/**
 * A collapsed entry above the live thread, which lists the conversations, each collapsed too. The
 * log stops following once it opens, so they stay in view. It is no live region, so opening it
 * announces nothing.
 */
export function Earlier({
  conversations,
  threads,
  onHold,
  ...actions
}: ThreadActions & {
  conversations: EarlierConversation[];
  threads: Record<string, Loaded>;
  onHold(): void;
}) {
  const [isOpen, setOpen] = useState(false);
  return (
    <details
      class="earlier"
      aria-live="off"
      onToggle={(event) => {
        const next = event.currentTarget.open;
        if (next) onHold();
        setOpen(next);
      }}
    >
      <summary>{t("earlier")}</summary>
      {isOpen &&
        conversations.map((one) => (
          <Thread key={one.id} conversation={one} loaded={threads[one.id]} {...actions} />
        ))}
    </details>
  );
}
