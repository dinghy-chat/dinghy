/** @jsxImportSource preact */
import { useEffect, useRef, useState } from "preact/hooks";
import type { Client, EarlierConversation, EarlierMessage } from "./client.ts";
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

export const earlierLines = (conversation: EarlierConversation): Line[] =>
  conversation.messages.flatMap(messageLines);

/**
 * Asks once, when the chat first opens for a visitor the host site signed in, and again for new
 * file URLs once they expire.
 */
export function useEarlier(client: Client, token: string | null, wanted: boolean) {
  const [conversations, setConversations] = useState<EarlierConversation[]>([]);
  const [asks, setAsks] = useState(0);
  const answered = useRef(-1);
  const lastAsk = useRef(0);
  useEffect(() => {
    if (!wanted || token === null || answered.current === asks) return;
    let active = true;
    client.earlier(token).then(
      (found) => {
        if (!active) return;
        answered.current = asks;
        setConversations(found);
      },
      () => {},
    );
    return () => {
      active = false;
    };
  }, [asks, client, token, wanted]);
  const refresh = () => {
    if (Date.now() - lastAsk.current < REFRESH_LIMIT_MS) return;
    lastAsk.current = Date.now();
    setAsks((current) => current + 1);
  };
  const more = (id: string, after: string) => {
    if (token === null) return;
    client.earlierMore(token, id, after).then(
      (page) =>
        setConversations((list) =>
          list.map((one) =>
            one.id === id && one.next === after
              ? { ...one, messages: one.messages.concat(page.messages), next: page.next }
              : one,
          ),
        ),
      () => {},
    );
  };
  return { conversations, refresh, more };
}

const noop = () => {};

const openImage = (line: Line) => {
  if (line.attachment) window.open(line.attachment.url, "_blank", "noopener");
};

function Thread({
  conversation,
  onExpired,
  onMore,
}: {
  conversation: EarlierConversation;
  onExpired(): void;
  onMore(id: string, after: string): void;
}) {
  const { next } = conversation;
  const lines = earlierLines(conversation);
  const date = new Date(conversation.startedAt).toLocaleDateString(language(), {
    dateStyle: "medium",
  });
  return (
    <section class="past">
      <p class="note">
        {conversation.subject !== null && <b>{conversation.subject} · </b>}
        <time dateTime={conversation.startedAt}>{date}</time>
      </p>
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
              onUploadError={onExpired}
              onRetry={noop}
            />
          </div>
        );
      })}
      {next !== null && (
        <button type="button" class="more" onClick={() => onMore(conversation.id, next)}>
          {t("earlierMore")}
        </button>
      )}
    </section>
  );
}

/**
 * A collapsed entry above the live thread. Its messages render only once it opens, and the log
 * stops following, so they stay in view. It is no live region, so opening it announces nothing.
 */
export function Earlier({
  conversations,
  onOpen,
  onExpired,
  onMore,
}: {
  conversations: EarlierConversation[];
  onOpen(): void;
  onExpired(): void;
  onMore(id: string, after: string): void;
}) {
  const [isOpen, setOpen] = useState(false);
  return (
    <details
      class="earlier"
      aria-live="off"
      onToggle={(event) => {
        const next = event.currentTarget.open;
        if (next) onOpen();
        setOpen(next);
      }}
    >
      <summary>{t("earlier")}</summary>
      {isOpen &&
        conversations.map((one) => (
          <Thread key={one.id} conversation={one} onExpired={onExpired} onMore={onMore} />
        ))}
    </details>
  );
}
