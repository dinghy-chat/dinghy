/** @jsxImportSource react */
import { createElement, useEffect, useLayoutEffect, useRef, useState } from "react";
import { newClientId } from "../../../packages/widget/src/compose.ts";
import { renderMarkdown } from "../../../packages/widget/src/markdown.ts";
import {
  ApiError,
  type ChangeRequest,
  type Message,
  type SuggestedReply,
  type WorkspaceApi,
} from "./api.ts";
import type { ComposeMode } from "./composer.tsx";
import { clockTime } from "./format.ts";
import { Icon } from "./icons.tsx";
import { useLoad } from "./load.ts";
import type { Act } from "./message-actions.tsx";
import { plural, type TextId, t } from "./text.ts";
import type { Line } from "./thread-lines.ts";
import type { ThreadProps } from "./thread-props.ts";

/** The server's limit on an "Ask to change" instruction. */
const INSTRUCTION_MAX_LENGTH = 500;
/** How long an Ask shows "Waiting" before it offers to ask again. Display only: no server limit. */
const STILL_WAITING_MS = 30_000;

type SendOutcome = "sent" | "gone" | "failed";

/**
 * The suggested replies that keys in draft mode wrote and that wait in a conversation, oldest first
 * as the thread reads, loaded again when one changes. Sending one puts the sent message in the thread at once.
 */
export function useSuggestedReplies({
  api,
  conversationId,
  version,
  act,
  keep,
}: {
  api: WorkspaceApi;
  conversationId: string;
  /** Goes up when a draft here changed. */
  version: number;
  act: Act;
  keep(message: Message): void;
}) {
  // biome-ignore lint/correctness/useExhaustiveDependencies: version asks for a load.
  const loaded = useLoad(
    () =>
      api
        .drafts(conversationId)
        .then((answer) =>
          [...answer.drafts].sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
        ),
    [api, conversationId, version],
  );
  const drop = (id: string) =>
    loaded.setData((current) => current?.filter((draft) => draft.id !== id) ?? null);
  /**
   * Sends a draft as it is, or with the operator's edit. `gone` when it was replaced or discarded
   * meanwhile. A draft another operator sent answers the message it sent, so it goes once.
   */
  const send = async (draft: SuggestedReply, body?: string): Promise<SendOutcome> => {
    let isGone = false;
    const done = await act(async () => {
      try {
        keep(await api.sendDraft(conversationId, draft.id, body));
      } catch (error) {
        isGone = error instanceof ApiError && error.status === 404;
        throw error;
      }
      drop(draft.id);
    });
    return done ? "sent" : isGone ? "gone" : "failed";
  };
  const discard = (draft: SuggestedReply) =>
    act(async () => {
      await api.discardDraft(conversationId, draft.id);
      drop(draft.id);
    });
  // Every write loads the drafts again rather than patch them, so a late answer cannot overwrite
  // what the server holds now.
  const request = async (draft: SuggestedReply, instruction: string) => {
    await api.askToChange(conversationId, draft.id, newClientId(), instruction);
    loaded.reload();
  };
  const cancel = async (draft: SuggestedReply, pending: ChangeRequest) => {
    await api.cancelChangeRequest(conversationId, draft.id, pending.id);
    loaded.reload();
  };
  /** The key's new draft replaces this one when it comes, as `version` loads it. */
  const askToChange = (draft: SuggestedReply, instruction: string) =>
    act(() => request(draft, instruction));
  const cancelAsk = (draft: SuggestedReply, pending: ChangeRequest) =>
    act(() => cancel(draft, pending));
  const askAgain = (draft: SuggestedReply, pending: ChangeRequest) =>
    act(async () => {
      await cancel(draft, pending);
      await request(draft, pending.instruction);
    });
  return { drafts: loaded.data ?? [], send, discard, askToChange, cancelAsk, askAgain };
}

/**
 * A draft's text. One of several is cut short, with a button that shows all of it, and it shows all
 * of it while the keyboard is on a button of its card, so nobody sends words they did not see.
 */
function DraftBody({ body, compact }: { body: string; compact: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const [isCut, setIsCut] = useState(false);
  const [isOpen, setIsOpen] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new body asks for a new measure.
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element || !compact) return;
    const measure = () => setIsCut(element.scrollHeight > element.clientHeight);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [body, compact]);
  return (
    <>
      {createElement(
        "div",
        { ref, className: isOpen ? "draft-body open" : "draft-body" },
        ...renderMarkdown(body, createElement),
      )}
      {compact && isCut && !isOpen && (
        <button type="button" className="draft-more" onClick={() => setIsOpen(true)}>
          {t("draftShowAll")}
        </button>
      )}
    </>
  );
}

function DraftActions({
  isStale,
  canSend,
  busy,
  onSend,
  onEdit,
  onDiscard,
}: {
  isStale: boolean;
  canSend: boolean;
  busy: boolean;
  onSend(): void;
  onEdit(): void;
  onDiscard(): void;
}) {
  const [asking, setAsking] = useState(false);
  // Keys keep React from turning one button into another, which showed a half-drawn pill.
  if (asking && canSend) {
    return (
      <div key="ask" className="sugg-actions" role="alert">
        <span className="draft-ask">{t("draftStaleAsk")}</span>
        <button type="button" className="pill small" onClick={() => setAsking(false)}>
          {t("cancel")}
        </button>
        <button type="button" className="pill dark small" disabled={busy} onClick={onSend}>
          {t("draftSendAnyway")}
        </button>
      </div>
    );
  }
  return (
    <div key="actions" className="sugg-actions">
      <button type="button" className="sugg-discard" disabled={busy} onClick={onDiscard}>
        {t("draftDiscard")}
      </button>
      {canSend && (
        <>
          <button type="button" className="pill small" disabled={busy} onClick={onEdit}>
            <Icon name="pencil" size={15} />
            {t("draftEdit")}
          </button>
          <button
            type="button"
            className="pill dark small"
            disabled={busy}
            onClick={isStale ? () => setAsking(true) : onSend}
          >
            <Icon name="arrowUp" size={15} />
            {t("draftSend")}
          </button>
        </>
      )}
    </div>
  );
}

function useIsLate(since: string) {
  const [isLate, setIsLate] = useState(false);
  useEffect(() => {
    const dueMs = Date.parse(since) + STILL_WAITING_MS - Date.now();
    setIsLate(dueMs <= 0);
    if (dueMs <= 0) return;
    const timer = setTimeout(() => setIsLate(true), dueMs);
    return () => clearTimeout(timer);
  }, [since]);
  return isLate;
}

function AskWaiting({
  draft,
  pending,
  handlers,
}: {
  draft: SuggestedReply;
  pending: ChangeRequest;
  handlers: DraftHandlers;
}) {
  const isLate = useIsLate(pending.createdAt);
  const name = draft.authorName;
  return (
    <div className="sugg-ask" role="status">
      <span className="sugg-ask-wait">
        {t(isLate ? "draftAskStillWaiting" : "draftAskWaiting", { name })}
      </span>
      <button
        type="button"
        className="sugg-discard"
        onClick={() => void handlers.onCancelAsk(draft, pending)}
      >
        {t("cancel")}
      </button>
      {isLate && (
        <button
          type="button"
          className="pill small"
          onClick={() => void handlers.onAskAgain(draft, pending)}
        >
          {t("draftAskAgain")}
        </button>
      )}
    </div>
  );
}

function AskForm({ draft, handlers }: { draft: SuggestedReply; handlers: DraftHandlers }) {
  const [instruction, setInstruction] = useState("");
  const [busy, setBusy] = useState(false);
  const wanted = instruction.trim();
  const submit = async () => {
    setBusy(true);
    if (await handlers.onAsk(draft, wanted)) setInstruction("");
    setBusy(false);
  };
  return (
    <form
      className="sugg-ask"
      onSubmit={(event) => {
        event.preventDefault();
        if (wanted !== "" && !busy) void submit();
      }}
    >
      <input
        aria-label={t("draftAskLabel", { name: draft.authorName })}
        placeholder={t("draftAskPlaceholder")}
        maxLength={INSTRUCTION_MAX_LENGTH}
        value={instruction}
        onChange={(event) => setInstruction(event.target.value)}
      />
      <button type="submit" className="pill small" disabled={busy || wanted === ""}>
        {t("draftAsk")}
      </button>
    </form>
  );
}

interface DraftHandlers {
  /** The visitor's name, as the card says who cannot see it yet. */
  visitor: string;
  /** The conversation is open and replies are on. */
  canSend: boolean;
  editingId: string | undefined;
  sendingIds: string[];
  onSend(draft: SuggestedReply): Promise<boolean>;
  onEdit(draft: SuggestedReply): void;
  onDiscard(draft: SuggestedReply): Promise<boolean>;
  onAsk(draft: SuggestedReply, instruction: string): Promise<boolean>;
  onCancelAsk(draft: SuggestedReply, pending: ChangeRequest): Promise<boolean>;
  onAskAgain(draft: SuggestedReply, pending: ChangeRequest): Promise<boolean>;
}

function DraftCard({
  draft,
  compact,
  handlers,
}: {
  draft: SuggestedReply;
  /** One of several, so it takes less room. */
  compact: boolean;
  handlers: DraftHandlers;
}) {
  const [busy, setBusy] = useState(false);
  const isStale = draft.status === "stale";
  const run = async (work: () => Promise<boolean>) => {
    setBusy(true);
    // The card goes on success, so only a failure needs the buttons back.
    if (!(await work())) setBusy(false);
  };
  return (
    <article
      className={isStale ? "sugg stale" : "sugg"}
      aria-label={t("draftLabel", { name: draft.authorName })}
    >
      <header className="sugg-head">
        <span className="sugg-mark">
          <Icon name="robot" size={11} />
        </span>
        {t("draftBy", { name: draft.authorName })}
        <time className="sugg-time" dateTime={draft.createdAt}>
          · {clockTime(draft.createdAt)}
        </time>
      </header>
      <div className={compact ? "sugg-bubble compact" : "sugg-bubble"}>
        <p className="sugg-private">
          <Icon name="eyeOff" size={13} />
          {isStale ? t("draftStale") : t("draftPrivate", { name: handlers.visitor })}
        </p>
        <DraftBody body={draft.body} compact={compact} />
      </div>
      <DraftActions
        isStale={isStale}
        canSend={handlers.canSend && handlers.editingId !== draft.id}
        busy={busy || handlers.sendingIds.includes(draft.id)}
        onSend={() => void run(() => handlers.onSend(draft))}
        onEdit={() => handlers.onEdit(draft)}
        onDiscard={() => void run(() => handlers.onDiscard(draft))}
      />
      {handlers.canSend && draft.changeRequest !== null && (
        <AskWaiting draft={draft} pending={draft.changeRequest} handlers={handlers} />
      )}
      {handlers.canSend && draft.changeRequest === null && draft.canAskToChange && (
        <AskForm draft={draft} handlers={handlers} />
      )}
    </article>
  );
}

export function DraftCards({ drafts, ...handlers }: DraftHandlers & { drafts: SuggestedReply[] }) {
  const waiting = drafts.filter((draft) => draft.status !== "stale");
  if (waiting.length === 0) return null;
  return (
    <div className="drafts">
      {waiting.map((draft) => (
        <DraftCard key={draft.id} draft={draft} compact={waiting.length > 1} handlers={handlers} />
      ))}
    </div>
  );
}

export function OlderDrafts({ drafts, ...handlers }: DraftHandlers & { drafts: SuggestedReply[] }) {
  const [isOpen, setIsOpen] = useState(false);
  const stale = drafts.filter((draft) => draft.status === "stale");
  if (stale.length === 0) return null;
  return (
    <div className="drafts older">
      <button
        type="button"
        className="sugg-stack"
        aria-expanded={isOpen}
        onClick={() => setIsOpen((current) => !current)}
      >
        <span className="sugg-mark">
          <Icon name="robot" size={13} />
        </span>
        {plural(stale.length, "draftsOlderOne", "draftsOlder")}
        <small className="sugg-why">{t("draftsOlderWhy", { name: handlers.visitor })}</small>
        <span className="sugg-caret">
          <Icon name="chevron" size={12} />
        </span>
      </button>
      {isOpen &&
        stale.map((draft) => (
          <DraftCard key={draft.id} draft={draft} compact handlers={handlers} />
        ))}
    </div>
  );
}

/** Where the folded suggestions go: before the visitor message that made them stale. */
export function staleBefore(drafts: SuggestedReply[]): string | null {
  const stale = drafts.filter((draft) => draft.status === "stale");
  return stale.at(-1)?.createdAt ?? null;
}

/** Above the message box while it holds a draft's text: sending it sends the draft. */
export function DraftChip({ draft, onCancel }: { draft: SuggestedReply; onCancel(): void }) {
  return (
    <div className="quote-chip">
      <Icon name="robot" size={16} />
      <span className="quote-chip-text">
        <strong>{t("draftEditing", { name: draft.authorName })}</strong>
      </span>
      <button
        type="button"
        className="icon-button"
        aria-label={t("draftEditCancel")}
        onClick={onCancel}
      >
        <Icon name="close" size={16} />
      </button>
    </div>
  );
}

function latestMessageSeq(lines: Line[]): bigint {
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (line?.seq == null) continue;
    if (line.kind === "text" || line.kind === "image" || line.kind === "file") return line.seq;
  }
  return 0n;
}

export function useDraftEdit({
  mode,
  quoting,
  lines,
  composer,
  suggestions,
  setDraft,
  setProblem,
}: Pick<ThreadProps, "composer" | "setDraft"> & {
  mode: ComposeMode;
  quoting: Line | null;
  lines: Line[];
  suggestions: ReturnType<typeof useSuggestedReplies>;
  setProblem(problem: TextId): void;
}) {
  // The bot's draft whose text is in the composer: sending a reply sends the draft. A note never
  // does, as in a conversation that closed meanwhile.
  const [editedDraft, setEditingDraft] = useState<(SuggestedReply & { afterSeq: bigint }) | null>(
    null,
  );
  // Reply to a message keeps the edited words but sends them with the quote as a normal reply.
  if (quoting !== null && editedDraft !== null) setEditingDraft(null);
  const editingDraft = mode === "reply" ? editedDraft : null;
  // The message and the updated suggestion can reach the inbox in either order.
  const messageWhileEditing =
    editingDraft !== null &&
    (latestMessageSeq(lines) > editingDraft.afterSeq ||
      (editingDraft.status === "open" &&
        suggestions.drafts.some((item) => item.id === editingDraft.id && item.status === "stale")));
  const [sendingIds, setSendingIds] = useState<string[]>([]);
  const restoring = useRef<typeof composer.editor.state.doc | null>(null);
  // A note, a quote or a switch to another thread takes the box for itself.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a change of mode or quote cancels restoration.
  useLayoutEffect(
    () => () => {
      restoring.current = null;
    },
    [mode, quoting],
  );
  const editDraft = (chosen: SuggestedReply) => {
    restoring.current = null;
    setEditingDraft({ ...chosen, afterSeq: latestMessageSeq(lines) });
    setDraft({ text: chosen.body, isNote: false });
  };
  const sendEdit = (body: string) => {
    if (editingDraft === null) return;
    // The editor has already cleared the sent text. Its document changes on the first new
    // keystroke, before the inbox saves the next draft.
    const cleared = composer.editor.state.doc;
    restoring.current = cleared;
    setSendingIds((ids) => [...ids, editingDraft.id]);
    setEditingDraft(null);
    void suggestions.send(editingDraft, body).then((outcome) => {
      setSendingIds((ids) => ids.filter((id) => id !== editingDraft.id));
      if (restoring.current !== cleared) return;
      restoring.current = null;
      if (outcome === "sent" || composer.editor.state.doc !== cleared) return;
      setDraft({ text: body, isNote: false });
      if (outcome === "gone") setProblem("draftGone");
      else setEditingDraft(editingDraft);
    });
  };
  return {
    editingDraft,
    editingId: editedDraft?.id,
    setEditingDraft,
    sendingIds,
    messageWhileEditing,
    sendEdit,
    editDraft,
  };
}
