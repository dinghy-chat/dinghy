/** @jsxImportSource preact */
// The help articles, over the chat, which stays as it was under them.
import { h } from "preact";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import type { ArticleTitle, Client } from "./client.ts";
import { renderMarkdown } from "./markdown.ts";
import { CloseButton } from "./panel.tsx";
import { t } from "./text.ts";

/** How long the visitor stops typing before a search. */
const SEARCH_DELAY_MS = 250;

/** What the server answered to the last request, which starts again on a failure. */
type Loaded<T> = T | "failed" | undefined;

function useAnswer<T>(ask: () => Promise<T>, delayMs: number, wanted: string | null) {
  const [answer, setAnswer] = useState<Loaded<T>>();
  const [attempt, setAttempt] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `wanted` says what `ask` asks for.
  useEffect(() => {
    if (wanted === null) return setAnswer(undefined);
    let isCurrent = true;
    const show = (next: T | "failed") => {
      if (isCurrent) setAnswer(() => next);
    };
    const timer = setTimeout(() => ask().then(show, () => show("failed")), delayMs);
    return () => {
      isCurrent = false;
      clearTimeout(timer);
    };
  }, [wanted, attempt]);
  const retry = answer === "failed" && (
    <button type="button" class="retry" onClick={() => setAttempt(attempt + 1)}>
      {t("helpFailed")}
    </button>
  );
  return { answer: answer === "failed" ? undefined : answer, retry };
}

/** A search over the workspace's articles, the list of them, and one open article. */
export function Help({
  client,
  token,
  hasReply,
  onBack,
  onClose,
}: {
  client: Client;
  /** Only on the chat page, where it is what lets the request in. */
  token: string | null;
  /** A reply came in the chat since. */
  hasReply: boolean;
  onBack(): void;
  onClose?: (() => void) | undefined;
}) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<ArticleTitle | null>(null);
  const q = query.trim();
  const list = useAnswer(() => client.articles(token, q), q === "" ? 0 : SEARCH_DELAY_MS, q);
  const article = useAnswer(() => client.article(token, open?.id ?? ""), 0, open?.id ?? null);
  const body = article.answer?.body;
  // Not parsed again for each key in the search.
  const text = useMemo(() => body !== undefined && renderMarkdown(body, h), [body]);
  const view = useRef<HTMLElement>(null);
  // The button that opened this view is gone from it, so the next key would go nowhere.
  // biome-ignore lint/correctness/useExhaustiveDependencies: each view takes the focus.
  useLayoutEffect(() => {
    const field = view.current?.querySelector("input");
    (field && matchMedia("(pointer: fine)").matches ? field : view.current)?.focus();
  }, [open]);
  const back = () => (open === null ? onBack() : setOpen(null));
  return (
    <section
      class="help"
      aria-label={t("help")}
      ref={view}
      tabIndex={-1}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.stopPropagation();
        back();
      }}
    >
      <div class="head">
        <button type="button" class="x" aria-label={t("back")} onClick={back}>
          <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true">
            <path
              d="m14 6-6 6 6 6"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
            />
          </svg>
        </button>
        <div class="scene">
          <b>{t("help")}</b>
        </div>
        {onClose && <CloseButton label={t("close")} onClick={onClose} />}
      </div>
      {open === null ? (
        <div class="log">
          <input
            type="search"
            aria-label={t("helpSearch")}
            placeholder={t("helpSearch")}
            value={query}
            onInput={(event) => setQuery(event.currentTarget.value)}
          />
          {list.retry}
          {list.answer?.map((one) => (
            <button type="button" class="topic" key={one.id} onClick={() => setOpen(one)}>
              {one.title}
            </button>
          ))}
          <p class="note" role="status">
            {list.answer?.length === 0 && t("helpNone")}
          </p>
        </div>
      ) : (
        <div class="log">
          <h2>{open.title}</h2>
          {article.retry}
          <div class="msg">{text}</div>
        </div>
      )}
      {hasReply && (
        <button type="button" class="jump" onClick={onBack}>
          {t("newReply")}
        </button>
      )}
    </section>
  );
}
