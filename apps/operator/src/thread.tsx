/** @jsxImportSource react */
import { useEffect, useRef, useState } from "react";
import { newClientId, uploadProblem } from "../../../packages/widget/src/compose.ts";
import type {
  Conversation,
  Label,
  Member,
  ReplyReceipts,
  SavedReply,
  SuggestedReply,
  WorkspaceApi,
} from "./api.ts";
import { type ComposeMode, Composer, type ComposerEditor, focusComposer } from "./composer.tsx";
import { useConversationActions } from "./conversation-actions.ts";
import type { Draft } from "./drafts.ts";
import { Icon } from "./icons.tsx";
import { ImportedThread } from "./imported.tsx";
import type { LabelPicks } from "./labels.tsx";
import { LinkCardView, useLinkPreview } from "./link-card.tsx";
import { previewCard } from "./link-preview.ts";
import { useTabVisible } from "./live.ts";
import { useLoad } from "./load.ts";
import { mentionsIn } from "./mentions.ts";
import { type InfoLine, MessageInfo, QuoteChip } from "./message.tsx";
import { type Act, quoteOf, useMessageActions } from "./message-actions.tsx";
import type { Outbox } from "./outbox.ts";
import { composerPicks } from "./picker.tsx";
import { Confirm } from "./popup.tsx";
import { hasReceipt, receiptOf } from "./receipts.tsx";
import { SaveReplyDialog } from "./saved-replies.tsx";
import { useShortcuts } from "./shortcuts.tsx";
import { ThreadSkeleton } from "./skeleton.tsx";
import { type StagedFile, StagedFiles } from "./staged-files.tsx";
import { type TextId, t } from "./text.ts";
import {
  DraftCards,
  DraftChip,
  OlderDrafts,
  staleBefore,
  useSuggestedReplies,
} from "./thread-drafts.tsx";
import { ThreadHead } from "./thread-head.tsx";
import { type Line, type ThreadCache, useThreadLines } from "./thread-lines.ts";
import { ThreadLog } from "./thread-log.tsx";
import { ErrorNote, failureText, Loading } from "./ui.tsx";
import { replyAuthor, title } from "./visitor.ts";
import { usePanel, VisitorPanel } from "./visitor-panel.tsx";

/**
 * Marks the conversation read up to its newest saved line while the operator can see it, and
 * again for each newer line. A failure is silent: the next line or visit tries again.
 */
function useMarkRead(
  api: WorkspaceApi,
  conversationId: string,
  lines: Line[],
  historyVersion: number,
  inView: boolean,
  onRead: (conversationId: string) => void,
) {
  const visible = useTabVisible();
  const newest = lines.reduce<bigint | null>(
    (max, line) => (line.seq !== null && (max === null || line.seq > max) ? line.seq : max),
    null,
  );
  const sent = useRef<{ historyVersion: number; seq: bigint } | null>(null);
  useEffect(() => {
    if (!visible || !inView || newest === null) return;
    if (sent.current?.historyVersion === historyVersion && sent.current.seq >= newest) return;
    const mark = { historyVersion, seq: newest };
    sent.current = mark;
    onRead(conversationId);
    // Again once saved, as a list load that left before the save may have brought the dot back.
    api.markRead(conversationId, newest.toString()).then(
      () => onRead(conversationId),
      () => {
        if (sent.current === mark) sent.current = null;
      },
    );
  }, [api, conversationId, newest, historyVersion, visible, inView, onRead]);
}

/** What the info dialog says about a line: its time, its author and, for a reply, its receipt. */
function infoOf(line: Line, author: string, receipts: ReplyReceipts | null): InfoLine | null {
  if (line.createdAt === undefined) return null;
  return {
    id: line.id,
    createdAt: line.createdAt,
    author,
    via: line.via,
    receipt:
      !hasReceipt(line) || receipts === null
        ? null
        : { isRead: receiptOf(line.seq, receipts) === "read" },
  };
}

export function Thread({
  api,
  cache,
  meId,
  conversationId,
  listedVisitorId,
  composer,
  version,
  members,
  labels,
  onLabelAdded,
  replying,
  mayDeleteAnyone,
  setupHint,
  emailAvailable,
  readOnly,
  suspended,
  draft,
  outbox,
  setDraft,
  staged,
  setStaged,
  receiptsVersion,
  savedReplies,
  draftsVersion,
  typingDraft,
  botTyping,
  onBack,
  nextAfterClose,
  onChanged,
  onLoaded,
  inView,
  clicked,
  find,
  onRead,
  onOpenContact,
  onOpenConversation,
}: {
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
  /** The operator added a label to the team from the picker. */
  onLabelAdded(): void;
  replying: string | null;
  /** An admin of a writable workspace: deletes the conversation and anyone's message in it. */
  mayDeleteAnyone: boolean;
  setupHint: React.ReactNode;
  /** This server sends email, so a transcript can go. */
  emailAvailable: boolean;
  /** The subscription ended: replies are off, except text in the welcome chat. */
  readOnly: boolean;
  suspended: boolean;
  conversationId: string;
  /**
   * The visitor, from the list row, so the contact loads beside the messages. Null when the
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
  /** Goes up when a bot's suggested reply here changed. */
  draftsVersion: number;
  /** What the visitor is typing and has not sent, or null. */
  typingDraft: string | null;
  /** The name of the bot that types a reply now, or null. */
  botTyping: string | null;
  onBack(): void;
  /**
   * Picks the conversation to open after this one closes, and returns what opens it once the close
   * saved.
   */
  nextAfterClose(conversationId: string): () => void;
  onChanged(): void;
  /** The conversation as each load finds it. */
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
  /** The operator read this conversation. */
  onRead(conversationId: string): void;
  onOpenContact(visitorId: string): void;
  onOpenConversation(id: string, status: "open" | "closed"): void;
}) {
  const [problem, setProblem] = useState<TextId | null>(null);
  // The find bar's words, or null while it is closed. A search result opens it with its words.
  const [finding, setFinding] = useState<{ query: string; opening: object } | null>(
    find === null ? null : { query: find.words, opening: find },
  );
  const [findAsks, setFindAsks] = useState(0);
  useEffect(() => {
    if (find !== null) setFinding({ query: find.words, opening: find });
  }, [find]);
  // Scrolled up, a new message is not seen yet, so it is not read either.
  const [away, setAway] = useState(false);
  const openFind = () => {
    setFinding((current) => current ?? { query: "", opening: {} });
    setFindAsks((asks) => asks + 1);
  };
  // A failure shows below the thread unless `report` puts it elsewhere.
  const act: Act = async (work, { fallback = "actionFailed", report = setProblem } = {}) => {
    setProblem(null);
    try {
      await work();
      return true;
    } catch (failure) {
      report(failureText(failure, {}, fallback));
      return false;
    }
  };
  const thread = useThreadLines({
    api,
    cache,
    conversationId,
    meId,
    outbox,
    version,
    receiptsVersion,
    onBack,
    onChanged,
    onLoaded,
  });
  const { conversation, online, welcome, receipts, lines } = thread;
  // A cached position may predate a restore. Wait for the server to confirm it.
  useMarkRead(
    api,
    conversationId,
    lines,
    thread.historyVersion,
    inView && !away && thread.synced,
    onRead,
  );
  const actions = useMessageActions({ api, conversationId, act, keep: thread.keep });
  const suggestions = useSuggestedReplies({
    api,
    conversationId,
    version: draftsVersion,
    act,
    keep: thread.keep,
  });
  const { quoting, setQuoting, info, setInfo, deleting, setDeleting } = actions;
  // A click on the row puts the caret in the reply once the chat loads, unless the operator
  // already moved the focus elsewhere.
  const hasConversation = conversation !== null;
  useEffect(() => {
    const focused = document.activeElement;
    if (
      hasConversation &&
      clicked &&
      (focused === document.body || focused?.matches('.row[aria-current="true"]'))
    ) {
      focusComposer();
    }
  }, [hasConversation, clicked]);
  // A reply to a message goes in the box, so the caret goes there.
  useEffect(() => {
    if (quoting !== null) focusComposer();
  }, [quoting]);
  const change = useConversationActions({
    api,
    conversationId,
    act,
    setConversation: thread.setConversation,
    onChanged,
    onBack,
    onLabelAdded,
  });
  const panel = usePanel();
  const visitorId = conversation?.visitor.id ?? listedVisitorId;
  // biome-ignore lint/correctness/useExhaustiveDependencies: version asks for a load.
  const contact = useLoad(
    () => (visitorId === null ? null : api.contact(visitorId)),
    [api, visitorId, version],
  );
  // Tagged with its visitor, as a visitor who signs in meanwhile makes the conversation another's.
  const history = useLoad(
    () =>
      visitorId === null
        ? null
        : api.contactHistory(visitorId).then((found) => ({ visitorId, found })),
    [api, visitorId],
  );
  const [earlierId, setEarlierId] = useState<string | null>(null);
  // A read-only workspace can still answer in its welcome chat, in text: the server takes it there.
  const repliesOffReason: TextId | null = suspended
    ? "suspendedHelp"
    : readOnly && welcome === null
      ? "readOnlyHelp"
      : null;
  // A closed conversation takes notes only. The choice lives with the draft, so a note typed
  // here never comes back as a reply after a reload or a visit to another conversation.
  const closed = conversation?.status === "closed";
  const mode: ComposeMode = closed || draft.isNote ? "note" : "reply";
  const [dropping, setDropping] = useState(false);
  // The bot's draft whose text is in the composer: sending a reply sends the draft. A note never
  // does, as in a conversation that closed meanwhile.
  const [editedDraft, setEditingDraft] = useState<SuggestedReply | null>(null);
  const editingDraft = mode === "reply" ? editedDraft : null;
  const uploadsOn = !readOnly && !suspended && mode === "reply";
  const stageFiles = (files: Iterable<File>) => {
    // Once, before the loop, so a good file cannot erase the warning about the one before it.
    setProblem(null);
    const added: StagedFile[] = [];
    for (const file of files) {
      const refusal = uploadProblem(file, true);
      if (refusal === null) added.push({ id: newClientId(), file });
      else setProblem(refusal);
    }
    setStaged((current) => [...current, ...added]);
  };
  const linkPreview = useLinkPreview({
    ask: (url) => api.linkPreview(conversationId, url),
    draft: draft.text,
    isActive: mode === "reply" && editingDraft === null,
    removedLinks: draft.removedLinks,
    setRemovedLinks: (removedLinks) => setDraft({ ...draft, removedLinks }),
  });
  const linesNow = useRef(thread.lines);
  linesNow.current = thread.lines;
  /**
   * Closes or reopens the conversation. A close opens the next chat, or none if the list is empty.
   * It stays if a reply is unsent when it saves, so a send the close refuses keeps its Retry.
   */
  const setStatus = (status: "open" | "closed") => {
    const next = status === "closed" ? nextAfterClose(conversationId) : null;
    void change.setStatus(status).then((saved) => {
      if (saved && linesNow.current.every((line) => line.status === "sent")) next?.();
    });
  };
  /** Puts the caret in the composer, as a reply or a note. A closed conversation takes notes only. */
  const write = (next: ComposeMode) => {
    if (repliesOffReason !== null) return;
    if (!closed && next !== mode) {
      setEditingDraft(null);
      setDraft({ ...draft, isNote: next === "note" });
    }
    focusComposer();
  };
  useShortcuts(
    conversation === null || !inView
      ? {}
      : {
          r: () => write("reply"),
          f: openFind,
          n: () => write("note"),
          // It takes Shift, so a stray E does not close a chat.
          // biome-ignore lint/correctness/noComponentHookFactories: a key name, not a component.
          E: () => setStatus(closed ? "open" : "closed"),
          i: () => {
            if (conversation.assigneeOperatorId === meId) return;
            void change.assign(meId, members.find((member) => member.id === meId)?.name ?? null);
          },
        },
  );

  if (conversation === null) {
    return (
      <div className="thread">
        <Loading failure={thread.loadFailure}>
          <ThreadSkeleton />
        </Loading>
      </div>
    );
  }
  const visitorName = title(conversation);
  /** Who wrote a line, as this thread names them. */
  const authorOf = (line: Line) => (line.fromVisitor ? visitorName : replyAuthor(line, meId));
  const send = (body: string, picked: ReadonlyMap<string, string>) => {
    // A note never carries the files: they would reach the visitor.
    const files = uploadsOn ? staged.map((one) => one.file) : [];
    if (editingDraft !== null && files.length === 0) {
      // The composer emptied itself, so a failure puts the text back. A draft replaced or discarded
      // meanwhile lets go of it, and the next Send sends the text as the operator's own reply.
      return void suggestions.send(editingDraft, body).then((outcome) => {
        if (outcome !== "failed") setEditingDraft(null);
        if (outcome === "sent") return;
        setDraft({ text: body, isNote: false });
        if (outcome === "gone") setProblem("draftGone");
      });
    }
    if (uploadsOn) setStaged(() => []);
    setProblem(null);
    // With files, an edited draft goes as the operator's own reply, after them, in place of the draft.
    if (editingDraft !== null) {
      setEditingDraft(null);
      void suggestions.discard(editingDraft);
    }
    // Only words carry the quote, so files sent alone leave it in the box.
    if (body === "") return void thread.send(files, null);
    void thread.send(files, {
      body,
      quote: quoting === null ? null : quoteOf(quoting, quoting.authorName ?? authorOf(quoting)),
      isNote: mode === "note",
      mentions: mode === "note" ? mentionsIn(body, members, picked) : [],
      preview: linkPreview.card,
    });
    setQuoting(null);
  };
  const editDraft = (chosen: SuggestedReply) => {
    setQuoting(null);
    setEditingDraft(chosen);
    setDraft({ text: chosen.body, isNote: false });
  };
  const canReply = repliesOffReason === null && !closed;
  const draftHandlers = {
    // A suggestion says who can't see it yet: the visitor's first name, as a reply would greet them.
    visitor: conversation.visitor.name?.split(" ")[0] ?? visitorName,
    canSend: canReply,
    onSend: async (chosen: SuggestedReply) => (await suggestions.send(chosen)) === "sent",
    onEdit: editDraft,
    onDiscard: (chosen: SuggestedReply) => {
      if (editedDraft?.id === chosen.id) setEditingDraft(null);
      return suggestions.discard(chosen);
    },
    onAsk: suggestions.askToChange,
    onCancelAsk: suggestions.cancelAsk,
    onAskAgain: suggestions.askAgain,
  };
  const assign = (operatorId: string | null) =>
    void change.assign(
      operatorId,
      members.find((member) => member.id === operatorId)?.name ?? null,
    );
  const labelPicks: LabelPicks = {
    all: labels,
    onChange: (labelId, added) => void change.setLabel(labelId, added),
    onCreate: (name) => void change.addLabel(name),
  };
  // A person handles it and a bot took part, so the bot can have it back.
  const canGiveBack =
    repliesOffReason === null &&
    conversation.bot !== null &&
    conversation.handler !== null &&
    conversation.handler.kind !== "bot";
  const infoLine =
    info === null
      ? null
      : infoOf(
          info,
          info.fromVisitor ? visitorName : (info.authorName ?? authorOf(info)),
          receipts,
        );
  return (
    <div className="conversation-view">
      <section
        className={dropping && uploadsOn ? "thread drop" : "thread"}
        aria-label={visitorName}
        onDragOver={(event) => {
          // A drag of selected text keeps its normal behavior.
          if (!event.dataTransfer.types.includes("Files")) return;
          event.preventDefault();
          setDropping(true);
        }}
        onDragLeave={() => setDropping(false)}
        onDrop={(event) => {
          setDropping(false);
          if (!event.dataTransfer.types.includes("Files")) return;
          event.preventDefault();
          if (uploadsOn) stageFiles(event.dataTransfer.files);
        }}
      >
        <ThreadHead
          conversation={conversation}
          welcome={welcome}
          online={online}
          members={members}
          meId={meId}
          mayDeleteAnyone={mayDeleteAnyone}
          onBack={onBack}
          onAssign={assign}
          labels={labelPicks}
          onStatus={setStatus}
          onSnooze={(snooze) => void change.setSnooze(snooze)}
          onBlocked={(blocked) => void change.setBlocked(blocked)}
          onDelete={() => change.setConfirming(true)}
          onTranscript={() => void change.sendTranscript()}
          canGiveBack={canGiveBack}
          onGiveBack={() => void change.giveBack()}
          emailAvailable={emailAvailable}
          panel={panel}
          onFind={openFind}
        />
        {change.confirming && (
          <Confirm
            title={t("deleteTitle")}
            text={t("deleteConfirm")}
            confirm={t("deleteYes")}
            onConfirm={() => void change.remove()}
            onCancel={() => change.setConfirming(false)}
          />
        )}
        {actions.replyDraft !== null && (
          <SaveReplyDialog
            api={api}
            source={{ kind: "message", body: actions.replyDraft }}
            onClose={() => actions.setReplyDraft(null)}
          />
        )}
        {deleting !== null && (
          <Confirm
            title={t("messageDeleteTitle")}
            text={t(deleting.kind === "note" ? "noteDeleteText" : "messageDeleteText")}
            confirm={t("messageDeleteYes")}
            onConfirm={() => void actions.removeMessage(deleting)}
            onCancel={() => setDeleting(null)}
          />
        )}
        {infoLine !== null && (
          <MessageInfo
            api={api}
            conversationId={conversationId}
            line={infoLine}
            onClose={() => setInfo(null)}
          />
        )}
        {conversation.visitor.isTest && setupHint}
        {conversation.visitor.blocked && (
          <p className="replying blocked" role="status">
            {t("blockedNote")}{" "}
            {!readOnly && !suspended && (
              <button
                type="button"
                className="text-button"
                onClick={() => void change.setBlocked(false)}
              >
                {t("undoBlock")}
              </button>
            )}
          </p>
        )}
        {replying !== null && (
          <p className="replying" role="status">
            {replying}
          </p>
        )}
        <ThreadLog
          conversation={conversation}
          members={members}
          savedReplies={savedReplies}
          lines={lines}
          receipts={receipts}
          who={{ meId, mayDeleteAnyone, canWrite: repliesOffReason === null, canReply }}
          actions={actions}
          typingDraft={typingDraft}
          botTyping={botTyping}
          draftCount={suggestions.drafts.length}
          scrolled={{ away, onAway: setAway }}
          older={thread.older}
          loadOlder={thread.loadOlder}
          loaded={thread.loaded}
          find={
            finding === null
              ? null
              : {
                  ...finding,
                  focusAsks: findAsks,
                  setQuery: (query) => setFinding({ ...finding, query }),
                  close: () => setFinding(null),
                }
          }
          drafts={<DraftCards drafts={suggestions.drafts} {...draftHandlers} />}
          olderDrafts={{
            node: <OlderDrafts drafts={suggestions.drafts} {...draftHandlers} />,
            before: staleBefore(suggestions.drafts),
          }}
          onUploadError={thread.refreshUploads}
          onRetry={thread.retry}
          onDiscard={thread.discard}
        />
        <ErrorNote text={problem} />
        {repliesOffReason !== null ? (
          <p className="closed">{t(repliesOffReason)}</p>
        ) : (
          <>
            {closed && (
              <p className="closed">
                <Icon name="done" size={18} />
                {t("closedHelp")}
              </p>
            )}
            <Composer
              shared={composer}
              draft={draft.text}
              setDraft={(text) => setDraft({ ...draft, text, isNote: mode === "note" })}
              onSend={send}
              onFiles={uploadsOn ? stageFiles : undefined}
              hasFiles={uploadsOn && staged.length > 0}
              picks={composerPicks(
                savedReplies,
                conversation.visitor,
                members,
                meId,
                mode === "note",
              )}
              mode={
                closed
                  ? { value: "note" }
                  : {
                      value: mode,
                      onChange: (next) => {
                        setEditingDraft(null);
                        setDraft({ ...draft, isNote: next === "note" });
                      },
                    }
              }
              onEscape={quoting === null ? undefined : () => setQuoting(null)}
              above={
                <>
                  {editingDraft !== null ? (
                    <DraftChip
                      draft={editingDraft}
                      onCancel={() => {
                        setEditingDraft(null);
                        setDraft({ text: "", isNote: false });
                      }}
                    />
                  ) : (
                    quoting !== null && (
                      <QuoteChip
                        quote={quoteOf(quoting, authorOf(quoting))}
                        visitorName={visitorName}
                        onCancel={() => setQuoting(null)}
                      />
                    )
                  )}
                  {linkPreview.card !== null && (
                    <LinkCardView
                      link={previewCard(linkPreview.card)}
                      onRemove={linkPreview.remove}
                    />
                  )}
                  {uploadsOn && (
                    <StagedFiles
                      files={staged}
                      onRemove={(id) =>
                        setStaged((current) => current.filter((one) => one.id !== id))
                      }
                    />
                  )}
                </>
              }
            />
          </>
        )}
      </section>
      {panel.shown && (
        <VisitorPanel
          conversation={conversation}
          contact={contact.data?.id === conversation.visitor.id ? contact.data : null}
          online={online}
          pages={thread.pages}
          members={members}
          overlay={!panel.wide}
          motion={panel.motion}
          onMoved={panel.moved}
          meId={meId}
          onAssign={assign}
          labels={labelPicks}
          onGiveBack={() => void change.giveBack()}
          onOpenContact={() => onOpenContact(conversation.visitor.id)}
          onOpenConversation={onOpenConversation}
          earlier={
            history.data?.visitorId === conversation.visitor.id
              ? history.data.found.conversations
              : []
          }
          onOpenEarlier={setEarlierId}
          onNote={async (note) => {
            const saved = await api.changeContact(conversation.visitor.id, { note });
            // A visitor who signed in meanwhile has their own contact, which this must not replace.
            contact.setData((current) => (current?.id === saved.id ? saved : current));
          }}
          onClose={panel.toggle}
        />
      )}
      {earlierId !== null && (
        <ImportedThread api={api} conversationId={earlierId} onClose={() => setEarlierId(null)} />
      )}
    </div>
  );
}
