/** @jsxImportSource react */
import { useEffect, useRef, useState } from "react";
import { newClientId, uploadProblem } from "../../../packages/widget/src/compose.ts";
import type { SuggestedReply } from "./api.ts";
import { type ComposeMode, Composer, focusComposer } from "./composer.tsx";
import { useConversationActions } from "./conversation-actions.ts";
import { Icon } from "./icons.tsx";
import { ImportedThread } from "./imported.tsx";
import type { LabelPicks } from "./labels.tsx";
import { LinkCardView, useLinkPreview } from "./link-card.tsx";
import { previewCard } from "./link-preview.ts";
import { mentionsIn } from "./mentions.ts";
import { MessageInfo, QuoteChip } from "./message.tsx";
import { type Act, quoteOf, useMessageActions } from "./message-actions.tsx";
import { composerPicks } from "./picker.tsx";
import { Confirm } from "./popup.tsx";
import { SaveArticleDialog } from "./save-article.tsx";
import { SaveReplyDialog } from "./saved-replies.tsx";
import { useShortcuts } from "./shortcuts.tsx";
import { ThreadSkeleton } from "./skeleton.tsx";
import { type StagedFile, StagedFiles } from "./staged-files.tsx";
import { type TextId, t } from "./text.ts";
import { useThreadContact } from "./thread-contact.ts";
import {
  DraftCards,
  DraftChip,
  OlderDrafts,
  staleBefore,
  useDraftEdit,
  useSuggestedReplies,
} from "./thread-drafts.tsx";
import { ThreadHead } from "./thread-head.tsx";
import { type Line, useThreadLines } from "./thread-lines.ts";
import { ThreadLog } from "./thread-log.tsx";
import type { ThreadProps } from "./thread-props.ts";
import { infoOf, useMarkRead } from "./thread-read.ts";
import { ErrorNote, failureText, Loading } from "./ui.tsx";
import { visitorName as nameOf, replyAuthor } from "./visitor.ts";
import { usePanel, VisitorPanel } from "./visitor-panel.tsx";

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
  isAdmin,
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
  articles,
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
}: ThreadProps) {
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
  // Once the panel has opened or had room beside this thread, keep the contact up to date.
  const needsContact = panel.wide || panel.open;
  const [contactRequested, setContactRequested] = useState(needsContact);
  if (needsContact && !contactRequested) setContactRequested(true);
  const contactId = contactRequested ? (conversation?.visitor.id ?? listedVisitorId) : null;
  const details = useThreadContact(api, contactId, version);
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
  const {
    editingDraft,
    editingId,
    setEditingDraft,
    sendingIds,
    messageWhileEditing,
    sendEdit,
    editDraft,
  } = useDraftEdit({ mode, quoting, lines, composer, suggestions, setDraft, setProblem });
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
  const assign = (operatorId: string | null) =>
    void change.assign(
      operatorId,
      members.find((member) => member.id === operatorId)?.name ?? null,
    );
  useShortcuts(
    conversation === null || !inView
      ? {}
      : {
          r: () => write("reply"),
          f: openFind,
          n: () => write("note"),
          // It takes Shift, so a stray E does not close a chat.
          E: () => setStatus(closed ? "open" : "closed"),
          i: () => {
            if (conversation.assigneeOperatorId === meId) return;
            assign(meId);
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
  const visitorName = nameOf(conversation.visitor);
  const authorOf = (line: Line) => (line.fromVisitor ? visitorName : replyAuthor(line, meId));
  const send = (body: string, picked: ReadonlyMap<string, string>) => {
    // A note never carries the files: they would reach the visitor.
    const files = uploadsOn ? staged.map((one) => one.file) : [];
    if (editingDraft !== null && files.length === 0) return sendEdit(body);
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
  const canReply = repliesOffReason === null && !closed;
  const draftHandlers = {
    // A suggestion says who can't see it yet: the visitor's first name, as a reply would greet them.
    visitor: conversation.visitor.name?.split(" ")[0] ?? visitorName,
    canSend: canReply,
    editingId,
    sendingIds,
    onSend: async (chosen: SuggestedReply) => (await suggestions.send(chosen)) === "sent",
    onEdit: (chosen: SuggestedReply) => {
      setQuoting(null);
      editDraft(chosen);
    },
    onDiscard: (chosen: SuggestedReply) => {
      if (editingId === chosen.id) setEditingDraft(null);
      return suggestions.discard(chosen);
    },
    onAsk: suggestions.askToChange,
    onCancelAsk: suggestions.cancelAsk,
    onAskAgain: suggestions.askAgain,
  };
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
          isAdmin={isAdmin}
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
        {actions.articleDraft !== null && (
          <SaveArticleDialog
            api={api}
            body={actions.articleDraft}
            onClose={() => actions.setArticleDraft(null)}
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
            canWrite={!readOnly && !suspended}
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
          articles={articles}
          lines={lines}
          receipts={receipts}
          who={{ meId, isAdmin, canWrite: repliesOffReason === null, canReply }}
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
              messageWhileEditing={messageWhileEditing}
              onFiles={uploadsOn ? stageFiles : undefined}
              hasFiles={uploadsOn && staged.length > 0}
              picks={composerPicks(
                savedReplies,
                articles,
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
          {...details}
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
          onOpenEarlier={setEarlierId}
          onClose={panel.toggle}
        />
      )}
      {earlierId !== null && (
        <ImportedThread api={api} conversationId={earlierId} onClose={() => setEarlierId(null)} />
      )}
    </div>
  );
}
