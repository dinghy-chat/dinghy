/** @jsxImportSource react */
import { type Editor, useEditorState } from "@tiptap/react";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { markdownHtml, plainText } from "../../../packages/widget/src/markdown.ts";
import { savedReplyText } from "../../../packages/widget/src/template.ts";
import type { ListedArticle, Member, SavedReply, Visitor } from "./api.ts";
import { useFadeOut } from "./motion.ts";
import { type TextId, t } from "./text.ts";

/** What opens the picker at the start of a word: `/` for saved replies, `@` for teammates. */
type Trigger = "/" | "@";

interface PickerItem {
  id: string;
  label: string;
  /** A quieter second line, such as the start of a saved reply. */
  detail: string | null;
  /** Puts it in the place of the trigger and the word typed after it. */
  insert(editor: Editor, place: { from: number; to: number }): void;
}

/**
 * What each trigger offers for the words typed after it, at most SHOWN_MAX. A trigger left out opens
 * nothing.
 */
export type PickerSources = Partial<
  Record<Trigger, (typed: string, searchBody?: boolean) => PickerItem[]>
>;

/** The keys the picker takes while it is open. Any other key types as usual. */
export type PickerKey = "ArrowUp" | "ArrowDown" | "Enter" | "Tab" | "Escape";

// A trigger at the start of a line or after a space, and the word typed after it so far.
const TYPED = /(?:^|\s)([/@])([^\s/@]*)$/;
const SHOWN_MAX = 8;

const TEXT: Record<Trigger, { list: TextId; none: TextId }> = {
  "/": { list: "pickerSavedReplies", none: "pickerNoSavedReplies" },
  "@": { list: "pickerMembers", none: "pickerNoMembers" },
};

interface Typed {
  trigger: Trigger;
  word: string;
  /** Where the trigger starts and the word ends, in the document. */
  from: number;
  to: number;
}

/** The item the arrows chose, for the trigger at `from` and the word typed after it. */
export interface Chosen extends Typed {
  index: number;
}

/**
 * The chosen item of the open list: the one the arrows chose for this trigger and word, within the
 * items it has now, or else the first. A new trigger or word starts at the first.
 */
export const chosenIndex = (chosen: Chosen | null, active: Typed, count: number): number =>
  chosen?.trigger === active.trigger && chosen.from === active.from && chosen.word === active.word
    ? Math.min(chosen.index, Math.max(count - 1, 0))
    : 0;

const isTrigger = (text: string | undefined): text is Trigger => text === "/" || text === "@";

/** The trigger before the caret and the word after it, or null. */
function typedTrigger(editor: Editor): Typed | null {
  const { $from, empty } = editor.state.selection;
  // A code block keeps a slash or an at sign as typed.
  if (!empty || $from.parent.type.spec.code) return null;
  // A line break reads as one, so a trigger can start a line of its own.
  const before = $from.parent.textBetween(0, $from.parentOffset, undefined, "\n");
  const [, trigger, word = ""] = TYPED.exec(before) ?? [];
  if (!isTrigger(trigger)) return null;
  return { trigger, word, from: $from.pos - word.length - 1, to: $from.pos };
}

/**
 * The one picker that both `/` and `@` open in the composer: the items that match the word typed
 * after the trigger, and the keys that move through them. Enter or Tab inserts the chosen item, and
 * Escape closes the picker until the next trigger.
 */
export function usePicker(editor: Editor, sources: PickerSources) {
  const [query, setQuery] = useState<string | null>(null);
  const search = useRef<HTMLInputElement>(null);
  const searching = query !== null;
  useEffect(() => {
    if (searching) search.current?.focus();
  }, [searching]);
  const trigger = useEditorState({
    editor,
    selector: ({ editor: current }) => typedTrigger(current),
  });
  // A toolbar search leaves the draft and selection untouched until an item is chosen.
  const typed: Typed | null =
    query === null
      ? trigger
      : {
          trigger: "/",
          word: query,
          from: editor.state.selection.from,
          to: editor.state.selection.to,
        };
  const [chosen, setChosen] = useState<Chosen | null>(null);
  // Where Escape closed it. Once the trigger is gone, after a space or a send, the next one opens.
  const [closedAt, setClosedAt] = useState<number | null>(null);
  const isTyping = typed !== null;
  useEffect(() => {
    if (!isTyping) setClosedAt(null);
  }, [isTyping]);
  // The teammates `@` wrote in, by the name it wrote, so two members with one name stay apart.
  const [picked] = useState(() => new Map<string, string>());
  const listId = useId();
  const find = typed === null ? undefined : sources[typed.trigger];
  const active =
    typed !== null && find !== undefined && (searching || typed.from !== closedAt) ? typed : null;
  const items = active === null || find === undefined ? [] : find(active.word, searching);
  const index = active === null ? 0 : chosenIndex(chosen, active, items.length);
  const optionId = (at: number) => `${listId}-${at}`;

  const activeId = items[index] === undefined ? undefined : optionId(index);
  const popup = useRef<HTMLDivElement>(null);
  const attach = useFadeOut(popup);
  useLayoutEffect(() => {
    if (activeId === undefined) {
      setChosen(null);
      return;
    }
    const box = popup.current;
    const row = document.getElementById(activeId);
    if (!box || !row) return;
    // Scroll only the popup. Its sticky search field covers the top of the list.
    const bounds = box.getBoundingClientRect();
    // During the opening animation the rectangles are scaled, but scrollTop is not.
    const scale = bounds.height / box.offsetHeight;
    const top = search.current?.getBoundingClientRect().bottom ?? bounds.top;
    const rect = row.getBoundingClientRect();
    if (rect.top < top) box.scrollTop += Math.floor((rect.top - top) / scale);
    else if (rect.bottom > bounds.bottom)
      box.scrollTop += Math.ceil((rect.bottom - bounds.bottom) / scale);
  }, [activeId]);

  const insert = (item: PickerItem) => {
    if (active === null) return;
    setQuery(null);
    item.insert(editor, active);
    if (active.trigger === "@") picked.set(item.label, item.id);
  };
  /** Takes a key while the picker is open. False lets the editor have it. */
  const press = (key: PickerKey): boolean => {
    if (active === null) return false;
    if (key === "Escape") {
      if (searching) {
        setQuery(null);
        editor.view.focus();
      }
      setClosedAt(active.from);
      return true;
    }
    const item = items[index];
    if (item === undefined) return false;
    if (key === "Enter" || key === "Tab") insert(item);
    else {
      const step = key === "ArrowDown" ? 1 : items.length - 1;
      setChosen({ ...active, index: (index + step) % items.length });
    }
    return true;
  };

  const list = active !== null && (
    <div ref={attach} className="popup up side-start picker">
      {searching && (
        <input
          ref={search}
          type="search"
          role="combobox"
          aria-controls={listId}
          aria-expanded="true"
          aria-activedescendant={activeId}
          aria-label={t("pickerSearch")}
          placeholder={t("pickerSearch")}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onBlur={() => setQuery(null)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            const key = event.key;
            if (key === "Escape" || key === "Enter" || key === "ArrowDown" || key === "ArrowUp") {
              event.preventDefault();
              event.stopPropagation();
              press(key);
            }
          }}
        />
      )}
      <div id={listId} role="listbox" aria-label={t(TEXT[active.trigger].list)}>
        {items.length === 0 ? (
          <p className="picker-none">{t(TEXT[active.trigger].none)}</p>
        ) : (
          items.map((item, at) => (
            <div
              key={item.id}
              id={optionId(at)}
              role="option"
              tabIndex={-1}
              aria-selected={at === index}
              className={at === index ? "item active" : "item"}
              // The editor keeps the focus and the caret, as with the formatting buttons.
              onMouseDown={(event) => {
                event.preventDefault();
                insert(item);
              }}
            >
              <span className="item-label">
                {item.label}
                {item.detail !== null && <small>{item.detail}</small>}
              </span>
            </div>
          ))
        )}
      </div>
    </div>
  );
  return {
    openReplies: () => {
      setChosen(null);
      setQuery(searching ? null : "");
    },
    press,
    list,
    picked,
    /** For the editor's ARIA attributes: the open list and its chosen item. */
    listId: active === null ? undefined : listId,
    activeId,
  };
}

/** Settings also searches the message text. */
export function matchesReply(reply: Pick<SavedReply, "shortcut" | "body">, query: string) {
  const term = query.trim().toLowerCase();
  return `/${reply.shortcut}`.includes(term) || reply.body.toLowerCase().includes(term);
}

/**
 * The saved replies whose shortcut holds the typed word, those that start with it first. Only the
 * shortcut, so Enter after ordinary text such as `/billing` sends it.
 */
const savedReplyItems =
  (replies: SavedReply[], visitor: Visitor) =>
  (typed: string, searchBody = false): PickerItem[] => {
    const word = typed.toLowerCase();
    return replies
      .filter((reply) => (searchBody ? matchesReply(reply, word) : reply.shortcut.includes(word)))
      .sort((a, b) => Number(b.shortcut.startsWith(word)) - Number(a.shortcut.startsWith(word)))
      .slice(0, SHOWN_MAX)
      .map((reply) => {
        const body = savedReplyText(reply.body, { ...visitor, language: visitor.locale });
        return {
          id: reply.id,
          label: `/${reply.shortcut}`,
          detail: plainText(body),
          // As a paste of Markdown is, so a reply of one paragraph joins the line it is typed in.
          insert: (editor, place) => {
            editor.chain().focus().setTextSelection(place).run();
            editor.view.pasteHTML(markdownHtml(body));
          },
        };
      });
  };

/** The words of a link's text, with the marks of Markdown as they are. */
const linkText = (text: string) => text.replace(/[\\[\]*_`]/g, "\\$&");

/**
 * The public articles whose title has the words, those in the visitor's language first. A pick
 * writes a link to the article.
 */
const articleItems =
  (articles: ListedArticle[], visitor: Visitor) =>
  (typed: string): PickerItem[] => {
    const words = typed.toLowerCase().split(/\s+/);
    const isTheirs = (one: ListedArticle) => one.locale.split("-")[0] === visitor.locale;
    return articles
      .filter(({ title }) => words.every((word) => title.toLowerCase().includes(word)))
      .sort((a, b) => Number(isTheirs(b)) - Number(isTheirs(a)))
      .flatMap(({ id, title, url }) =>
        url === null
          ? []
          : [
              {
                id,
                label: title,
                detail: t("pickerArticle"),
                insert: (editor: Editor, place: { from: number; to: number }) => {
                  editor.chain().focus().setTextSelection(place).run();
                  editor.view.pasteHTML(markdownHtml(`[${linkText(title)}](${url})`));
                },
              },
            ],
      )
      .slice(0, SHOWN_MAX);
  };

/** The teammates whose name holds the typed word. A pick writes `@Name`, which names the mention. */
const memberItems =
  (members: Member[]) =>
  (typed: string): PickerItem[] =>
    members
      .filter((member) => member.name.toLowerCase().includes(typed.toLowerCase()))
      .slice(0, SHOWN_MAX)
      .map((member) => ({
        id: member.id,
        label: member.name,
        detail: null,
        insert: (editor, place) =>
          editor
            .chain()
            .focus()
            .insertContentAt(place, { type: "text", text: `@${member.name} ` })
            .run(),
      }));

/**
 * What `/` and `@` offer in a composer: the saved replies, filled for the visitor, and in a note
 * the other teammates. The search that the button opens also finds help articles. A typed `/` does
 * not, so Enter after ordinary text such as `/billing` sends it.
 */
export const composerPicks = (
  savedReplies: SavedReply[],
  articles: ListedArticle[],
  visitor: Visitor,
  members: Member[],
  meId: string,
  isNote: boolean,
): PickerSources => ({
  "/": (typed, searchBody) => [
    ...savedReplyItems(savedReplies, visitor)(typed, searchBody),
    ...(searchBody ? articleItems(articles, visitor)(typed) : []),
  ],
  ...(isNote && { "@": memberItems(members.filter((member) => member.id !== meId)) }),
});
