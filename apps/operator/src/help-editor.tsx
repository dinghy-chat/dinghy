/** @jsxImportSource react */
import {
  createElement,
  type ReactNode,
  type RefObject,
  useDeferredValue,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { articleElements, parseArticle } from "../../../packages/widget/src/article-markdown.ts";
import { ARTICLE_BODY_MAX, ARTICLE_TITLE_MAX } from "../../../packages/widget/src/shared.ts";
import type { Article, HelpCenterOverview, HelpImage, ListedArticle, WorkspaceApi } from "./api.ts";
import { LeaveGuard } from "./appearance.tsx";
import { type ArticleFormat, formatEdit, type TextEdit } from "./article-format.ts";
import { localeChoices, localeLabel } from "./help-parts.tsx";
import { Icon, type IconName } from "./icons.tsx";
import { type Action, useAction } from "./load.ts";
import { leave } from "./nav.ts";
import { Select } from "./popup.tsx";
import { type TextId, t } from "./text.ts";
import { toast } from "./toast.tsx";
import { ErrorNote, Field, Page, Switch } from "./ui.tsx";

/** The most characters the server takes for an article's description. */
const DESCRIPTION_MAX = 500;
const IMAGE_TYPES = "image/png,image/jpeg,image/webp,image/gif";

const TOOLS: { format: ArticleFormat; icon: IconName; name: TextId }[] = [
  { format: "heading", icon: "textAa", name: "articleHeading" },
  { format: "bold", icon: "textBold", name: "formatBold" },
  { format: "italic", icon: "textItalic", name: "formatItalic" },
  { format: "link", icon: "link", name: "formatLink" },
  { format: "bullets", icon: "listBullets", name: "formatBulleted" },
  { format: "numbers", icon: "listNumbers", name: "formatNumbered" },
  { format: "tip", icon: "info", name: "articleTip" },
];

/** Writes a change as if the operator typed it, so undo takes it back. */
function applyEdit(area: HTMLTextAreaElement, { from, to, insert, select }: TextEdit) {
  area.focus();
  area.setSelectionRange(from, to);
  if (!document.execCommand("insertText", false, insert)) {
    area.setRangeText(insert, from, to, "end");
    area.dispatchEvent(new Event("input", { bubbles: true }));
  }
  area.setSelectionRange(...select);
}

/**
 * Puts what `next` makes of its words in place of an image's mark, and keeps the caret where the
 * person now writes. Without the focus it stays without, because the person may be in another field.
 */
function replaceMark(area: HTMLTextAreaElement, id: number, next: (words: string) => string) {
  const end = `](#upload-${id})`;
  const wordsEnd = area.value.indexOf(end);
  if (wordsEnd < 0) return;
  // The description may hold pairs of brackets, so this looks back for the one that opens it. When
  // the person deleted that, only the mark's end goes, and never the text before it.
  let wordsStart = wordsEnd;
  let from = wordsEnd;
  let closed = 0;
  for (let at = wordsEnd - 1; at >= 0 && area.value[at] !== "\n"; at -= 1) {
    if (area.value[at] === "]") closed += 1;
    else if (area.value[at] === "[") {
      if (closed === 0) {
        wordsStart = at + 1;
        from = area.value[at - 1] === "!" ? at - 1 : at;
        break;
      }
      closed -= 1;
    }
  }
  const to = wordsEnd + end.length;
  const insert = next(area.value.slice(wordsStart, wordsEnd));
  if (document.activeElement !== area) {
    area.setRangeText(insert, from, to, "preserve");
    area.dispatchEvent(new Event("input", { bubbles: true }));
    return;
  }
  const moved = (at: number) =>
    at <= from ? at : at >= to ? at + insert.length - (to - from) : from + insert.length;
  const select: [number, number] = [moved(area.selectionStart), moved(area.selectionEnd)];
  applyEdit(area, { from, to, insert, select });
}

/** Uploads images into the text. Each has a mark at the caret until it is there. */
function useImages(
  api: WorkspaceApi,
  area: RefObject<HTMLTextAreaElement | null>,
  /** The article whose images the text shows when it opens. */
  shownIn: string | null,
  /** Takes 1 when an upload starts and -1 when it ends. */
  onUploads: (change: 1 | -1) => void,
) {
  const [images, setImages] = useState<ReadonlyMap<string, HelpImage>>(new Map());
  const add = (more: HelpImage[]) =>
    setImages((known) => new Map([...known, ...more.map((one) => [one.markdown, one] as const)]));
  // biome-ignore lint/correctness/useExhaustiveDependencies: an article's images load once.
  useEffect(() => {
    if (shownIn === null) return;
    // Without them the preview shows each image's description.
    api.articleImages(shownIn).then(
      (answer) => add(answer.images),
      () => {},
    );
  }, [api, shownIn]);
  const { failure, run } = useAction(undefined, {
    400: "uploadWrongType",
    413: "helpImageTooLarge",
  });
  const marks = useRef(0);
  const upload = async (files: File[]) => {
    const box = area.current;
    if (box === null || files.length === 0) return;
    const waiting = files.map((file) => {
      marks.current += 1;
      const words = file.name.replace(/\.\w+$/, "").replace(/[[\]]/g, "");
      return { file, words, id: marks.current, shown: t("articleImageMark", { name: words }) };
    });
    const insert = waiting.map(({ id, shown }) => `![${shown}](#upload-${id})`).join("\n\n");
    const { selectionStart: from, selectionEnd: to } = box;
    applyEdit(box, { from, to, insert, select: [from + insert.length, from + insert.length] });
    const replace = (id: number, next: (words: string) => string) =>
      area.current !== null && replaceMark(area.current, id, next);
    onUploads(1);
    await run(async () => {
      for (const { file, words, id, shown } of waiting) {
        const image = await api.addHelpImage(file);
        add([image]);
        // The person may have written a better description meanwhile.
        replace(id, (now) => `![${now === shown ? words : now}](${image.markdown})`);
      }
    });
    // After a failure, the marks of the images that did not come.
    for (const { id } of waiting) replace(id, () => "");
    onUploads(-1);
  };
  return { images, failure, upload };
}

function BodyField({
  api,
  body,
  setBody,
  shownIn,
  isUploading,
  onUploads,
}: {
  api: WorkspaceApi;
  body: string;
  setBody(body: string): void;
  shownIn: string | null;
  isUploading: boolean;
  onUploads(change: 1 | -1): void;
}) {
  const id = useId();
  const area = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const { images, failure, upload } = useImages(api, area, shownIn, onUploads);
  // A long article must not slow the typing down, so its preview follows.
  const shown = useDeferredValue(body);
  const preview = useMemo(() => {
    const nodes = parseArticle(shown, {
      image: (src) => {
        const image = images.get(src);
        return image === undefined
          ? null
          : { src: image.url, width: image.width, height: image.height };
      },
    });
    return articleElements<ReactNode>(nodes, (tag, props, ...children) => {
      const { class: className, ...rest } = props ?? {};
      return createElement(
        tag,
        {
          ...rest,
          ...(className !== undefined && { className }),
          ...(tag === "a" && { target: "_blank", rel: "noopener noreferrer" }),
        },
        ...children,
      );
    });
  }, [shown, images]);
  return (
    <div className="help-write">
      <div className="help-body">
        <label className="setting-label" htmlFor={id}>
          {t("articleBody")}
        </label>
        <div className="help-box">
          <fieldset className="format-tools" aria-label={t("formatTools")}>
            {TOOLS.map(({ format, icon, name }) => (
              <button
                key={format}
                type="button"
                className="icon-button"
                aria-label={t(name)}
                // The text keeps its selection while the button is pressed.
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                  const box = area.current;
                  if (box === null) return;
                  const { value, selectionStart, selectionEnd } = box;
                  applyEdit(box, formatEdit(format, value, selectionStart, selectionEnd));
                }}
              >
                <Icon name={icon} size={18} />
              </button>
            ))}
            <button
              type="button"
              className="icon-button"
              aria-label={t("articleImage")}
              disabled={isUploading}
              onClick={() => picker.current?.click()}
            >
              <Icon name="image" size={18} />
            </button>
          </fieldset>
          <textarea
            ref={area}
            id={id}
            required
            spellCheck
            value={body}
            onChange={(event) => setBody(event.target.value)}
            onPaste={(event) => {
              const { files } = event.clipboardData;
              // A copy from Word holds its text and a picture of it. The text is what is meant.
              if (files.length === 0 || event.clipboardData.getData("text/plain") !== "") return;
              event.preventDefault();
              void upload([...files]);
            }}
            onDrop={(event) => {
              const { files } = event.dataTransfer;
              if (files.length === 0) return;
              event.preventDefault();
              void upload([...files]);
            }}
          />
        </div>
        <input
          ref={picker}
          className="file"
          type="file"
          multiple
          hidden
          accept={IMAGE_TYPES}
          aria-label={t("articleImage")}
          onChange={(event) => {
            const files = [...(event.currentTarget.files ?? [])];
            // Cleared, so picking the same file again uploads it again.
            event.currentTarget.value = "";
            void upload(files);
          }}
        />
        <p className="hint" role="status">
          {t(isUploading ? "articleImageUploading" : "articleBodyHint")}
        </p>
        <ErrorNote text={failure} />
      </div>
      <section className="help-preview" aria-label={t("articlePreview")}>
        <span className="setting-label">{t("articlePreview")}</span>
        {createElement("div", { className: "help-prose" }, ...preview)}
      </section>
    </div>
  );
}

/** What the editor opens with. */
export type ArticleSource =
  | { kind: "edit"; article: Article }
  | { kind: "new"; locale: string; title: string; categoryId: string | null }
  /** The original's text, to translate in place. */
  | { kind: "translate"; of: Article; locale: string };

const startOf = (source: ArticleSource) => {
  if (source.kind === "new") {
    return { ...source, description: "", body: "", isPublished: true, shownIn: null };
  }
  const article = source.kind === "edit" ? source.article : source.of;
  const { title, description, body } = article;
  return source.kind === "edit"
    ? {
        title,
        description,
        body,
        locale: article.locale,
        categoryId: article.categoryId,
        isPublished: article.publishedAt !== null,
        shownIn: article.id,
      }
    : // The server puts it in the translation of the original's category.
      {
        title,
        description,
        body,
        locale: source.locale,
        categoryId: undefined,
        isPublished: false,
        shownIn: article.id,
      };
};

/** The other languages of an article, and a choice to add one. */
function Translations({
  article,
  articles,
  locales,
  onOpen,
  onTranslate,
}: {
  article: Article;
  articles: ListedArticle[];
  locales: string[];
  onOpen(id: string): void;
  onTranslate(locale: string): void;
}) {
  const all = articles.filter((one) => one.groupId === article.groupId);
  const others = all.filter((one) => one.id !== article.id);
  return (
    <div className="help-translations">
      <span className="setting-label">{t("articleTranslations")}</span>
      <div className="actions">
        {others.map((one) => (
          <button
            key={one.id}
            type="button"
            className="pill small"
            onClick={() => leave(() => onOpen(one.id))}
          >
            {localeLabel(one.locale)}
          </button>
        ))}
        <Select
          label={t("articleTranslate")}
          placeholder={t("articleTranslate")}
          value=""
          choices={localeChoices(
            locales,
            all.map((one) => one.locale),
          )}
          onChange={(locale) => leave(() => onTranslate(locale))}
        />
      </div>
    </div>
  );
}

/**
 * One article, or a new one. A page and not a dialog, because a long text must not go with a click
 * beside it.
 */
export function ArticleEditor({
  api,
  source,
  overview,
  articles,
  locales,
  opening,
  onOpen,
  onTranslate,
  onDone,
}: {
  api: WorkspaceApi;
  source: ArticleSource;
  overview: HelpCenterOverview;
  articles: ListedArticle[];
  /** The languages the help center has already. */
  locales: string[];
  /** The load of another article, which takes this one's place. */
  opening: Action;
  onOpen(id: string): void;
  onTranslate(id: string, locale: string): void;
  onDone(): void;
}) {
  const [start] = useState(() => startOf(source));
  const [article, setArticle] = useState(source.kind === "edit" ? source.article : null);
  const [title, setTitle] = useState(start.title);
  const [description, setDescription] = useState(start.description);
  const [body, setBody] = useState(start.body);
  const [locale, setLocale] = useState(start.locale);
  const [categoryId, setCategoryId] = useState(start.categoryId);
  const [isPublished, setIsPublished] = useState(start.isPublished);
  const [uploads, setUploads] = useState(0);
  const { busy, failure, run } = useAction(() => toast("saved"));
  const saved = article ?? start;
  const unsaved =
    title !== saved.title ||
    description !== saved.description ||
    body !== saved.body ||
    (article !== null &&
      (isPublished !== (article.publishedAt !== null) || categoryId !== article.categoryId));
  const tooLong = body.length > ARTICLE_BODY_MAX;
  const disabled = busy || uploads > 0 || tooLong || !unsaved || !title.trim() || !body.trim();
  const save = () =>
    run(async () => {
      const input = {
        title,
        description,
        body,
        isPublished,
        ...(categoryId !== undefined && { categoryId }),
      };
      const next = article
        ? await api.changeArticle(article.id, input)
        : await api.addArticle({
            ...input,
            locale,
            ...(source.kind === "translate" && { translationOf: source.of.id }),
          });
      // The guard finishes a pending move when this revision becomes clean. Stay keeps its ID.
      setArticle({ ...next, title, description, body });
      setCategoryId(next.categoryId);
    });

  const inLocale = overview.categories.filter((one) => one.locale === locale);
  const categories = inLocale
    .filter((one) => one.parentId === null)
    .flatMap((one) => [
      { value: one.id, label: one.name },
      ...inLocale
        .filter((section) => section.parentId === one.id)
        .map((section) => ({ value: section.id, label: `${one.name} / ${section.name}` })),
    ]);
  const heading =
    article !== null
      ? article.title
      : source.kind === "translate"
        ? t("articleTranslateTitle", { language: localeLabel(source.locale) })
        : t("articleNew");
  return (
    <Page
      title={heading}
      {...(article?.url != null && {
        context: (
          <a href={article.url} target="_blank" rel="noopener noreferrer">
            {article.url}
          </a>
        ),
      })}
    >
      <LeaveGuard unsaved={unsaved} {...(!disabled && { save })} busy={busy} />
      <form
        className="article-form"
        inert={busy || opening.busy}
        onSubmit={async (event) => {
          event.preventDefault();
          if (!disabled && (await save())) onDone();
        }}
      >
        <Field
          label={t("articleTitle")}
          placeholder={t("articleTitlePlaceholder")}
          maxLength={ARTICLE_TITLE_MAX}
          required
          autoComplete="off"
          value={title}
          onChange={setTitle}
        />
        <Field
          label={t("articleDescription")}
          hint={t("articleDescriptionHint")}
          maxLength={DESCRIPTION_MAX}
          multiline
          value={description}
          onChange={setDescription}
        />
        <div className="help-places">
          {source.kind === "new" && article === null && (
            <div className="help-place">
              <span className="setting-label">{t("helpLanguage")}</span>
              <Select
                label={t("helpLanguage")}
                value={locale}
                choices={localeChoices([...locales, locale])}
                onChange={(next) => {
                  setLocale(next);
                  setCategoryId(null);
                }}
              />
            </div>
          )}
          {categoryId !== undefined && categories.length > 0 && (
            <div className="help-place">
              <span className="setting-label">{t("articleCategory")}</span>
              <Select
                label={t("articleCategory")}
                value={categoryId ?? ""}
                choices={[{ value: "", label: t("articleNoCategory") }, ...categories]}
                onChange={(next) => setCategoryId(next === "" ? null : next)}
              />
            </div>
          )}
        </div>
        <BodyField
          api={api}
          body={body}
          setBody={setBody}
          shownIn={start.shownIn}
          isUploading={uploads > 0}
          onUploads={(change) => setUploads((count) => count + change)}
        />
        {tooLong && (
          <p className="bad" role="alert">
            {t("articleTooLong", { limit: ARTICLE_BODY_MAX.toLocaleString() })}
          </p>
        )}
        <Switch
          label={t("articlePublished")}
          hint={t("articlePublishedHelp")}
          checked={isPublished}
          onChange={setIsPublished}
        />
        {article !== null && (
          <Translations
            article={article}
            articles={articles}
            locales={locales}
            onOpen={onOpen}
            onTranslate={(next) => onTranslate(article.id, next)}
          />
        )}
        <ErrorNote text={failure ?? opening.failure} />
        <div className="dialog-actions">
          <button type="button" className="pill" disabled={busy} onClick={() => leave(onDone)}>
            {t("cancel")}
          </button>
          <button type="submit" className="pill dark" disabled={disabled}>
            {t("save")}
          </button>
        </div>
      </form>
    </Page>
  );
}
