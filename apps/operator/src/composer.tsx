/** @jsxImportSource react */
import { Placeholder } from "@tiptap/extensions";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { EditorState, Plugin } from "@tiptap/pm/state";
import {
  type ChainedCommands,
  type Editor,
  EditorContent,
  Extension,
  useEditor,
  useEditorState,
} from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { type ReactNode, type RefObject, useEffect, useId, useRef, useState } from "react";
import { acceptedFiles, enterSends } from "../../../packages/widget/src/compose.ts";
import { markdownHtml, SAFE_LINK } from "../../../packages/widget/src/markdown.ts";
import { MESSAGE_MAX } from "../../../packages/widget/src/shared.ts";
import { splitSelectedLines } from "./composer-lines.ts";
import { laterSave } from "./drafts.ts";
import { Icon, type IconName } from "./icons.tsx";
import { type PickerKey, type PickerSources, usePicker } from "./picker.tsx";
import { Confirm } from "./popup.tsx";
import { hasFormatting, linkHref, toMarkdown } from "./rich-text.ts";
import { Keys } from "./shortcuts.tsx";
import { type TextId, t } from "./text.ts";
import { Choices, EmojiButton, type Option } from "./ui.tsx";

/** Puts the caret in the message box after the next render, which may switch reply and note. */
export const focusComposer = () =>
  requestAnimationFrame(() =>
    document.querySelector<HTMLElement>(".compose:not(.editing) .ProseMirror")?.focus(),
  );

/** A reply goes to the visitor, and a note stays with the team. */
export type ComposeMode = "reply" | "note";

const MODES: Option<ComposeMode>[] = [
  { value: "reply", label: "composeReply", icon: "reply" },
  { value: "note", label: "composeNote", icon: "lock" },
];

/** What the editor's keys, paste and formats read from the composer's latest render. */
interface Latest {
  label: string;
  placeholder: string;
  setDraft(draft: string): void;
  send(): void;
  onEscape: (() => void) | undefined;
  onFiles: ((files: Iterable<File>) => void) | undefined;
  openLink(): void;
  /** Gives a key to the picker of saved replies and teammates. False when it is closed. */
  pick(key: PickerKey): boolean;
  /** The picker's list and its chosen item, for screen readers. Set once the picker has drawn. */
  picking: { listId?: string | undefined; activeId?: string | undefined };
}

const markdownByDoc = new WeakMap<ProseMirrorNode, string>();

/**
 * A document's Markdown, made once. A key's length check reads the document before and after it,
 * and the draft reads the one after, so each key serializes one document instead of three.
 */
function markdownOf(doc: ProseMirrorNode): string {
  let markdown = markdownByDoc.get(doc);
  if (markdown === undefined) {
    markdown = toMarkdown(doc.toJSON());
    markdownByDoc.set(doc, markdown);
  }
  return markdown;
}

/** Runs commands on the editor, which keeps the focus. */
const run = (editor: Editor, commands: (chain: ChainedCommands) => ChainedCommands) =>
  commands(editor.chain().focus()).run();

/**
 * Code over several lines, or in a code block already, toggles code blocks, and code inside a line
 * toggles inline code.
 */
function toggleCode(editor: Editor) {
  const { from, to } = editor.state.selection;
  const isBlock =
    editor.isActive("codeBlock") ||
    editor.state.doc.textBetween(from, to, "\n", "\n").includes("\n");
  run(editor, (chain) =>
    isBlock
      ? chain
          .command(({ tr }) => {
            if (!editor.isActive("codeBlock")) splitSelectedLines(tr, false);
            return true;
          })
          .toggleCodeBlock()
      : chain.toggleCode(),
  );
}

/** Toggles a bulleted or numbered list on only the selected lines. */
function toggleList(editor: Editor, kind: "bullet" | "ordered") {
  run(editor, (chain) => {
    const split = chain.command(({ tr }) => {
      splitSelectedLines(tr, true);
      return true;
    });
    return kind === "bullet" ? split.toggleBulletList() : split.toggleOrderedList();
  });
}

/**
 * Each formatting button: its text, its icon, its key with Cmd or Ctrl, the marks or nodes that
 * show it as on, and what it does.
 */
const FORMATS: {
  name: TextId;
  icon: IconName;
  key?: string;
  active: string[];
  apply(editor: Editor, latest: Latest): void;
}[] = [
  {
    name: "formatBold",
    icon: "textBold",
    key: "b",
    active: ["bold"],
    apply: (editor) => run(editor, (chain) => chain.toggleBold()),
  },
  {
    name: "formatItalic",
    icon: "textItalic",
    key: "i",
    active: ["italic"],
    apply: (editor) => run(editor, (chain) => chain.toggleItalic()),
  },
  { name: "formatCode", icon: "code", key: "e", active: ["code", "codeBlock"], apply: toggleCode },
  {
    name: "formatLink",
    icon: "link",
    key: "k",
    active: ["link"],
    apply: (_, latest) => latest.openLink(),
  },
  {
    name: "formatBulleted",
    icon: "listBullets",
    active: ["bulletList"],
    apply: (editor) => toggleList(editor, "bullet"),
  },
  {
    name: "formatNumbered",
    icon: "listNumbers",
    active: ["orderedList"],
    apply: (editor) => toggleList(editor, "ordered"),
  },
];

const ON_MAC = /Mac|iPhone|iPad/.test(navigator.platform);

/** "Bold (⌘B)" on a Mac and "Bold (Ctrl+B)" elsewhere. */
const shortcutLabel = (name: TextId, key: string | undefined) =>
  key === undefined
    ? t(name)
    : t("withShortcut", {
        name: t(name),
        keys: `${ON_MAC ? "⌘" : "Ctrl+"}${key.toUpperCase()}`,
      });

/** A line in a code block, a list item in a list, and a line break anywhere else. */
const newLine = (editor: Editor) =>
  editor.commands.first(({ commands }) => [
    () => commands.newlineInCode(),
    () => commands.splitListItem("listItem"),
    () => commands.setHardBreak(),
  ]);

/**
 * The composer's keys: Enter sends (on a phone it starts a line), Shift+Enter starts a line or a
 * list item, Escape cancels, and each format's key does what its button does. While the picker is
 * open, it takes the arrows, Enter, Tab and Escape first. It also keeps the Markdown within a
 * message's length, so a reply cannot fail on the server for its size.
 */
const composerExtension = (latest: RefObject<Latest>, savedReply: boolean) =>
  Extension.create({
    name: "composer",
    // Ahead of the lists', the code block's and the marks' own keys.
    priority: 1000,
    addKeyboardShortcuts: () => ({
      ...Object.fromEntries(
        FORMATS.filter((one) => one.key !== undefined).map((one) => [
          `Mod-${one.key}`,
          ({ editor }: { editor: Editor }) => {
            one.apply(editor, latest.current);
            return true;
          },
        ]),
      ),
      // On a phone, the return key starts a line, and the Send button sends.
      Enter({ editor }) {
        if (latest.current.pick("Enter")) return true;
        if (savedReply || !enterSends()) return newLine(editor);
        latest.current.send();
        return true;
      },
      Tab() {
        return latest.current.pick("Tab");
      },
      ArrowUp() {
        return latest.current.pick("ArrowUp");
      },
      ArrowDown() {
        return latest.current.pick("ArrowDown");
      },
      "Shift-Enter": ({ editor }) => newLine(editor),
      // With nothing to cancel, Escape leaves the box, so the app's single keys work again.
      Escape({ editor }) {
        const { onEscape } = latest.current;
        if (latest.current.pick("Escape")) return true;
        if (onEscape === undefined) editor.commands.blur();
        else onEscape();
        return true;
      },
    }),
    addProseMirrorPlugins: () => [
      new Plugin({
        // A change that does not lengthen the Markdown, such as a deletion, always goes through.
        filterTransaction: (transaction, state) => {
          // The article and saved reply forms show their own limits and disable Save.
          if (savedReply || !transaction.docChanged) return true;
          const length = markdownOf(transaction.doc).length;
          return length <= MESSAGE_MAX || length <= markdownOf(state.doc).length;
        },
      }),
    ],
  });

const NO_LATEST: Latest = {
  label: "",
  placeholder: "",
  setDraft: () => {},
  send: () => {},
  onEscape: undefined,
  onFiles: undefined,
  openLink: () => {},
  pick: () => false,
  picking: {},
};

/**
 * The rich text editor and what it shares with the composer that shows it. The inbox keeps one
 * for every thread, so a switch moves it instead of building a new one: ProseMirror's setup was
 * a third of a switch's script time.
 */
export interface ComposerEditor {
  editor: Editor;
  latest: RefObject<Latest>;
  /** The last draft received or sent to the inbox. The editor may already have newer text. */
  synced: RefObject<string>;
  later: ReturnType<typeof laterSave>;
  /** Whether a composer showed it before, whose text and undo history the next one must drop. */
  used: RefObject<boolean>;
}

/**
 * The editor, kept in step with the draft, which stays Markdown. The editor holds the live text,
 * and a new reply's draft saves once the typing pauses, so a key renders only the composer.
 * A waiting draft saves at once when the box loses the caret, closes, or the page goes. An edit of
 * a sent reply and a saved reply field update their local state immediately.
 */
export function useComposerEditor(mode: "draft" | "edit" | "saved", draft = ""): ComposerEditor {
  const latest = useRef(NO_LATEST);
  const synced = useRef(draft);
  const used = useRef(false);
  // The thread whose keys wait, so a switch within the wait still saves them to that thread.
  const waitingFor = useRef(NO_LATEST.setDraft);
  const [later] = useState(() =>
    laterSave((text) => {
      // The next key can arrive before React renders this save. Only a different draft replaces it.
      synced.current = text;
      waitingFor.current(text);
    }),
  );
  // Made once: everything it reads goes through refs, and new options on each render would make
  // Tiptap set them again on each render of the inbox.
  const [options] = useState<Parameters<typeof useEditor>[0]>(() => ({
    extensions: [
      StarterKit.configure({
        heading: false,
        horizontalRule: false,
        strike: false,
        underline: false,
        dropcursor: false,
        gapcursor: false,
        trailingNode: false,
        link: {
          openOnClick: false,
          defaultProtocol: "https",
          isAllowedUri: (url) => SAFE_LINK.test(url),
        },
      }),
      Placeholder.configure({ placeholder: () => latest.current.placeholder }),
      composerExtension(latest, mode === "saved"),
    ],
    // The app's content security policy refuses inline styles, so app.css holds Tiptap's.
    injectCSS: false,
    content: markdownHtml(draft),
    autofocus: mode === "edit" && "end",
    editorProps: {
      attributes: (): Record<string, string> => {
        const { listId, activeId } = latest.current.picking;
        return {
          role: "textbox",
          "aria-multiline": "true",
          "aria-label": latest.current.label,
          ...(mode !== "saved" && { "aria-autocomplete": "list" }),
          class: "compose-field",
          ...(listId !== undefined && { "aria-controls": listId }),
          ...(activeId !== undefined && { "aria-activedescendant": activeId }),
        };
      },
      handlePaste: (view, event) => {
        const data = event.clipboardData;
        const text = data?.getData("text/plain") ?? "";
        const { onFiles } = latest.current;
        // A copy from Word or Excel holds its text and a picture of it. The text is what is meant.
        if (text === "" && onFiles !== undefined && data?.files.length) {
          onFiles(data.files);
          return true;
        }
        // pasteHTML below pastes again with an empty event, which the default paste takes.
        if (text === "") return false;
        const { selection } = view.state;
        const keepsDefault =
          // Code keeps its stars and dashes, as typed.
          selection.$from.parent.type.spec.code ||
          hasFormatting(data?.getData("text/html") ?? "") ||
          // A link pasted over words makes them a link.
          (!selection.empty && SAFE_LINK.test(text.trim()));
        if (keepsDefault) return false;
        // As Markdown, which also keeps the text's single line breaks.
        view.pasteHTML(markdownHtml(text));
        return true;
      },
    },
    onUpdate: ({ editor }) => {
      const text = markdownOf(editor.state.doc);
      if (mode === "draft") {
        waitingFor.current = latest.current.setDraft;
        later.queue(text);
      } else {
        synced.current = text;
        latest.current.setDraft(text);
      }
    },
    onBlur: later.flush,
  }));
  const editor = useEditor(options);
  useEffect(() => {
    // A reload would lose the last keys. The save stores the draft before it returns.
    addEventListener("pagehide", later.flush);
    return () => {
      removeEventListener("pagehide", later.flush);
      later.flush();
    };
  }, [later]);
  return { editor, latest, synced, later, used };
}

/** Replaces the editor's text, outside the undo history, so Cmd+Z cannot bring the old text back. */
const replaceText = (editor: Editor, markdown: string) =>
  editor
    .chain()
    .setMeta("addToHistory", false)
    .setContent(markdownHtml(markdown), { emitUpdate: false })
    .run();

/** Shows `draft` in the composer's editor, and keeps the two in step while it shows. */
function useDraft({ editor, synced, later, used }: ComposerEditor, draft: string) {
  // biome-ignore lint/correctness/useExhaustiveDependencies: the draft it opens with, read once.
  useEffect(() => {
    // The keys still waiting belong to the thread before, so they save there first.
    later.flush();
    if (used.current) {
      // A new state, as the thread before left its undo steps: Cmd+Z would bring its text here.
      replaceText(editor, draft);
      const { doc, plugins } = editor.state;
      editor.view.updateState(EditorState.create({ doc, plugins }));
    } else if (synced.current !== draft) replaceText(editor, draft);
    synced.current = draft;
    used.current = true;
    return later.flush;
  }, [editor, later]);
  useEffect(() => {
    if (draft === synced.current) return;
    // A draft set elsewhere, such as a bot's draft to edit, replaces the keys still waiting.
    later.cancel();
    synced.current = draft;
    // Keep the caret if the operator already typed the same text.
    if (draft !== markdownOf(editor.state.doc)) replaceText(editor, draft);
  }, [draft, editor, later, synced]);
  // Empties the box after a send. The draft may still be empty, as its save waits for a pause in
  // the typing, so emptying the draft alone would not reach the editor.
  return () => {
    later.cancel();
    synced.current = "";
    replaceText(editor, "");
  };
}

/** The Inbox and saved replies use the same commands, keyboard shortcuts and link editor. */
function useFormatting({ editor, latest }: ComposerEditor, layout: "composer" | "dialog") {
  const compact = layout === "dialog";
  const formatsId = useId();
  // The address being typed for a link, or null while the link field is closed.
  const [typedLink, setTypedLink] = useState<string | null>(null);
  const active = useEditorState({
    editor,
    selector: ({ editor: current }) =>
      FORMATS.map((one) => one.active.some((name) => current.isActive(name))),
  });
  const href = typedLink === null ? undefined : linkHref(typedLink);
  const closeLink = () => {
    setTypedLink(null);
    editor.commands.focus();
  };
  const saveLink = () => {
    if (href === undefined) return;
    const { empty, $from } = editor.state.selection;
    const isNew = empty && !editor.isActive("link");
    run(editor, (chain) => {
      // A caret inside a link changes the whole link, and a selection changes what it selects.
      const target = empty ? chain.extendMarkRange("link") : chain;
      if (href === "") return target.unsetLink();
      if (isNew) {
        const text = { type: "text", text: href, marks: [{ type: "link", attrs: { href } }] };
        const needsSpace = /\S$/.test($from.nodeBefore?.text ?? "");
        return target.insertContent(needsSpace ? [{ type: "text", text: " " }, text] : text);
      }
      return target.setLink({ href });
    });
    // The caret goes after the link, and the link ends there: a Tiptap link takes in the words
    // typed at its end.
    run(editor, (chain) => chain.setTextSelection(editor.state.selection.to).unsetMark("link"));
    setTypedLink(null);
  };

  const openLink = () => setTypedLink(editor.getAttributes("link").href ?? "");
  const linkField =
    typedLink === null ? null : (
      <div className="link-field">
        <input
          // Text, not url, so the browser's own check cannot stop the form's Send.
          type="text"
          className="link-address"
          inputMode="url"
          autoComplete="off"
          // biome-ignore lint/a11y/noAutofocus: the operator asked for a link, so its address is next.
          autoFocus
          aria-label={t("linkAddress")}
          placeholder={t(compact ? "linkAddress" : "linkPlaceholder")}
          aria-invalid={href === undefined}
          value={typedLink}
          onChange={(event) => setTypedLink(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              saveLink();
            } else if (event.key === "Escape") {
              event.preventDefault();
              closeLink();
            }
          }}
        />
        <button
          type="button"
          className={compact ? "icon-button" : "pill"}
          aria-label={compact ? t("cancelLink") : undefined}
          onClick={closeLink}
        >
          {compact ? <Icon name="close" size={17} /> : t("cancel")}
        </button>
        <button
          type="button"
          className={compact ? "icon-button" : "pill dark"}
          aria-label={compact ? t("saveLink") : undefined}
          disabled={href === undefined}
          onClick={saveLink}
        >
          {compact ? <Icon name="check" size={18} /> : t("save")}
        </button>
      </div>
    );
  const tools = (
    <fieldset id={formatsId} className="format-tools" aria-label={t("formatTools")}>
      {FORMATS.map((one, index) => {
        const label = shortcutLabel(one.name, one.key);
        return (
          <button
            key={one.name}
            type="button"
            className="icon-button"
            aria-label={label}
            aria-pressed={active[index]}
            aria-expanded={one.icon === "link" ? typedLink !== null : undefined}
            // The editor keeps its selection while the button is pressed.
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => one.apply(editor, latest.current)}
          >
            <Icon name={one.icon} size={18} />
          </button>
        );
      })}
    </fieldset>
  );
  return { formatsId, tools, linkField, openLink };
}

/** A form field with the Inbox's formatting, without the send action or thread draft. */
export function useTextEditor(
  body: string,
  setBody: (body: string) => void,
  label: string,
  placeholder = "",
) {
  const shared = useComposerEditor("saved", body);
  const { editor, latest } = shared;
  const { tools, linkField, openLink } = useFormatting(shared, "dialog");
  latest.current = {
    ...NO_LATEST,
    label,
    placeholder,
    setDraft: setBody,
    onEscape: () => editor.view.dom.closest("dialog")?.close(),
    openLink,
  };
  useEffect(() => editor.view.dispatch(editor.state.tr), [editor]);
  return {
    linking: linkField !== null,
    field: (
      <div className="box saved-reply-editor">
        {tools}
        {linkField}
        <EditorContent editor={editor} className="compose-text" />
      </div>
    ),
  };
}

/** The composer that edits a sent reply, in place of its bubble, with an editor of its own. */
export function EditComposer(props: Omit<ComposerProps, "editing" | "shared">) {
  const shared = useComposerEditor("edit", props.draft);
  return <Composer {...props} editing shared={shared} />;
}

interface ComposerProps {
  draft: string;
  setDraft(draft: string): void;
  /** The text, and the teammates `@` wrote in it, by name. */
  onSend(body: string, picked: ReadonlyMap<string, string>): void;
  messageWhileEditing?: boolean;
  /** Undefined when only text can go, as in a read-only workspace's welcome chat. */
  onFiles: ((files: Iterable<File>) => void) | undefined;
  /** Files wait to go, so Send works with no text. */
  hasFiles?: boolean;
  /** Escape in the box: cancels a quote or an edit. */
  onEscape?: (() => void) | undefined;
  /** Above the text, such as the quote a reply carries. */
  above?: ReactNode;
  /** Reply or Note, for a new message. With no onChange it is fixed, as in a closed conversation. */
  mode?: { value: ComposeMode; onChange?(mode: ComposeMode): void } | undefined;
  /** It edits a sent reply, in place of its bubble. */
  editing?: boolean;
  /** What `/` and `@` offer here: saved replies, and teammates in a note. */
  picks: PickerSources;
  /** The editor it shows. */
  shared: ComposerEditor;
}

export function Composer({
  draft,
  setDraft,
  onSend,
  messageWhileEditing = false,
  onFiles,
  hasFiles = false,
  onEscape,
  above,
  mode,
  editing = false,
  picks,
  shared,
}: ComposerProps) {
  const fileInput = useRef<HTMLInputElement>(null);
  // A phone keeps the formatting buttons behind one toggle, so the field gets the row.
  const [showsFormats, setShowsFormats] = useState(false);
  const { formatsId, tools, linkField, openLink } = useFormatting(shared, "composer");
  const isNote = mode?.value === "note";

  const [asking, setAsking] = useState(false);
  if (asking && !messageWhileEditing) setAsking(false);
  const send = (confirmed = false) => {
    // From the editor itself, as the draft may not have saved the last keys yet.
    const body = markdownOf(editor.state.doc).trim();
    if (body === "" && !hasFiles) return;
    if (messageWhileEditing && !confirmed) {
      setAsking(true);
      return;
    }
    // An edit keeps its text until the server takes it, so a failed save loses nothing. The keys
    // still waiting must not save the sent text back over the empty box.
    if (!editing) {
      clear();
      setDraft("");
    }
    onSend(body, new Map(picker.picked));
    if (!editing) picker.picked.clear();
  };
  const now: Latest = {
    label: t(editing ? "editLabel" : isNote ? "composeNoteLabel" : "replyLabel"),
    placeholder: editing ? "" : t(isNote ? "composeNotePlaceholder" : "replyPlaceholder"),
    setDraft,
    send,
    onEscape,
    onFiles,
    openLink,
    pick: (key) => picker.press(key),
    picking: {},
  };
  const { editor, latest } = shared;
  latest.current = now;
  const clear = useDraft(shared, draft);
  const picker = usePicker(editor, picks);
  now.picking = { listId: picker.listId, activeId: picker.activeId };
  // The label, the placeholder and the picker's chosen item show once the editor draws again.
  // biome-ignore lint/correctness/useExhaustiveDependencies: isNote and the chosen item change them.
  useEffect(
    () => editor.view.dispatch(editor.state.tr),
    [editor, isNote, picker.listId, picker.activeId],
  );

  const form = (
    // biome-ignore lint/a11y/useKeyWithClickEvents: arrows and Space on a radio fire this click too.
    <form
      className={[
        "compose",
        editing && "editing",
        isNote && "note",
        showsFormats && "formatting",
        linkField !== null && "linking",
      ]
        .filter(Boolean)
        .join(" ")}
      // A click on Reply or Note puts the caret in the box, even on the one already chosen, which
      // fires no change.
      onClick={(event) => {
        if (event.target instanceof HTMLInputElement && event.target.type === "radio") {
          focusComposer();
        }
      }}
      onSubmit={(event) => {
        event.preventDefault();
        send();
      }}
    >
      {mode?.onChange !== undefined && (
        <Choices
          label={t("composeMode")}
          value={mode.value}
          options={MODES}
          onChange={mode.onChange}
        />
      )}
      <div className="box">
        {above}
        {/* The key that comes back here, while the box is empty and has no focus. */}
        {!editing && draft === "" && <Keys keys={isNote ? "n" : "r"} />}
        {picker.list}
        <EditorContent editor={editor} className="compose-text" />
        {linkField}
        <div className="compose-tools">
          {picks["/"] && (
            <button
              type="button"
              className="icon-button reply-picker"
              title={t("insertReplyOrArticle")}
              aria-label={t("insertReplyOrArticle")}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                // Commit the draft before search takes focus. A late blur save can overwrite the pick.
                shared.later.flush();
                picker.openReplies();
              }}
            >
              <Icon name="book" size={18} />
            </button>
          )}
          {onFiles !== undefined && (
            <>
              <input
                ref={fileInput}
                className="file"
                type="file"
                multiple
                accept={acceptedFiles(true)}
                aria-label={t("attach")}
                tabIndex={-1}
                onChange={(event) => {
                  onFiles(event.target.files ?? []);
                  event.target.value = "";
                }}
              />
              <button
                type="button"
                className="icon-button"
                aria-label={t("attach")}
                title={t("attach")}
                onClick={() => fileInput.current?.click()}
              >
                <Icon name="clip" size={18} />
              </button>
            </>
          )}
          <EmojiButton onPick={(emoji) => run(editor, (chain) => chain.insertContent(emoji))} />
          <button
            type="button"
            className="icon-button format-toggle"
            aria-label={t("formatTools")}
            title={t("formatTools")}
            aria-pressed={showsFormats}
            aria-controls={formatsId}
            onClick={() => setShowsFormats((shows) => !shows)}
          >
            <Icon name="textAa" size={18} />
          </button>
          <span className="tools-divider" aria-hidden="true" />
          {tools}
          {editing ? (
            <span className="edit-actions">
              <button type="button" className="pill" onClick={onEscape}>
                {t("cancel")}
              </button>
              <button type="submit" className="pill dark">
                {t("saveEdit")}
              </button>
            </span>
          ) : isNote ? (
            <button type="submit" className="pill dark send-note">
              {t("addNote")}
            </button>
          ) : (
            <button type="submit" className="send" aria-label={t("send")} title={t("send")}>
              <Icon name="arrowUp" size={16} />
            </button>
          )}
        </div>
      </div>
    </form>
  );
  return (
    <>
      {form}
      {asking && messageWhileEditing && (
        <Confirm
          title={t("draftMessageWhileEditing")}
          text={t("draftConfirmEditedReply")}
          cancel={t("draftKeepEditing")}
          confirm={t("draftSendAnyway")}
          onCancel={() => {
            setAsking(false);
            focusComposer();
          }}
          onConfirm={() => {
            setAsking(false);
            send(true);
          }}
        />
      )}
    </>
  );
}
