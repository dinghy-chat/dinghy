/** @jsxImportSource react */
import { type ReactNode, useRef, useState } from "react";
import { ARTICLES_MAX } from "../../../packages/widget/src/shared.ts";
import type {
  Article,
  HelpCategory,
  HelpCenterOverview,
  ListedArticle,
  WorkspaceApi,
} from "./api.ts";
import { timeOrDate } from "./format.ts";
import { HelpDesignTab } from "./help-design.tsx";
import { ArticleEditor, type ArticleSource } from "./help-editor.tsx";
import { MoveTab } from "./help-move.tsx";
import { localeChoices, localeLabel } from "./help-parts.tsx";
import { HelpSettingsTab } from "./help-settings.tsx";
import { Icon } from "./icons.tsx";
import { type Action, useAction, useLoad } from "./load.ts";
import { leave } from "./nav.ts";
import { Confirm, Menu, type MenuItem, Select } from "./popup.tsx";
import { oneOrMany, t } from "./text.ts";
import { toast } from "./toast.tsx";
import {
  Choices,
  ErrorNote,
  Field,
  FormDialog,
  Loading,
  type Option,
  Page,
  StatusNote,
} from "./ui.tsx";

const CATEGORY_NAME_MAX = 200;
const CATEGORY_DESCRIPTION_MAX = 500;
/** A category's articles that show before Show all. */
const SHOWN_FIRST = 30;

type Tab = "articles" | "design" | "settings" | "searches" | "move";

const byLocale = <T extends { locale: string }>(rows: T[], locale: string) =>
  rows.filter((one) => one.locale === locale);

/** The IDs with one moved up or down by one place. */
function movedIds(ids: string[], id: string, by: -1 | 1): string[] {
  const from = ids.indexOf(id);
  const to = from + by;
  if (from < 0 || to < 0 || to >= ids.length) return ids;
  const next = ids.filter((one) => one !== id);
  next.splice(to, 0, id);
  return next;
}

/** The rows with those in `ids` in that order, in the places that these rows have now. */
function inOrder<T extends { id: string }>(rows: T[], ids: string[]): T[] {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const moved = new Set(ids);
  const next = [...ids];
  return rows.map((row) => (moved.has(row.id) ? (byId.get(next.shift() ?? "") ?? row) : row));
}

type CategoryForm =
  | { kind: "new"; parent: HelpCategory | null }
  | { kind: "edit"; category: HelpCategory }
  | { kind: "translate"; of: HelpCategory };

function CategoryDialog({
  api,
  form,
  locale,
  overview,
  locales,
  onSaved,
  onClose,
}: {
  api: WorkspaceApi;
  form: CategoryForm;
  locale: string;
  overview: HelpCenterOverview;
  locales: string[];
  onSaved(): void;
  onClose(): void;
}) {
  const known = form.kind === "edit" ? form.category : form.kind === "translate" ? form.of : null;
  const [name, setName] = useState(known?.name ?? "");
  const [description, setDescription] = useState(known?.description ?? "");
  const free =
    form.kind === "translate"
      ? localeChoices(
          locales,
          overview.categories
            .filter((one) => one.groupId === form.of.groupId)
            .map((one) => one.locale),
        )
      : [];
  const [target, setTarget] = useState(
    free.find((one) => locales.includes(one.value))?.value ?? free[0]?.value ?? locale,
  );
  const { busy, failure, run } = useAction(() => {
    toast("saved");
    onSaved();
  });
  const title =
    form.kind === "edit"
      ? t("categoryEditTitle", { name: form.category.name })
      : form.kind === "translate"
        ? t("categoryTranslateTitle", { name: form.of.name })
        : form.parent === null
          ? t("categoryNew")
          : t("sectionNewIn", { name: form.parent.name });
  return (
    <FormDialog
      title={title}
      failure={failure}
      submitLabel={t("save")}
      submitDisabled={busy || name.trim() === ""}
      onSubmit={(close) =>
        void run(async () => {
          if (form.kind === "edit") {
            await api.changeHelpCategory(form.category.id, { name, description });
          } else {
            await api.addHelpCategory({
              name,
              description,
              locale: form.kind === "translate" ? target : locale,
              ...(form.kind === "new" && form.parent !== null && { parentId: form.parent.id }),
              ...(form.kind === "translate" && { translationOf: form.of.id }),
            });
          }
          close();
        })
      }
      onClose={onClose}
    >
      <div className="dialog-fields">
        {form.kind === "translate" && (
          <Select label={t("helpLanguage")} value={target} choices={free} onChange={setTarget} />
        )}
        <Field
          data-autofocus
          label={t("categoryName")}
          maxLength={CATEGORY_NAME_MAX}
          required
          autoComplete="off"
          value={name}
          onChange={setName}
        />
        <Field
          label={t("categoryDescription")}
          hint={t("categoryDescriptionHint")}
          multiline
          maxLength={CATEGORY_DESCRIPTION_MAX}
          value={description}
          onChange={setDescription}
        />
      </div>
    </FormDialog>
  );
}

function ArticleRow({
  article,
  busy,
  onEdit,
  onMove,
  onDelete,
}: {
  article: ListedArticle;
  busy: boolean;
  onEdit(): void;
  /** Absent in a search's results, which are in the search's order. */
  onMove: ((by: -1 | 1) => void) | undefined;
  onDelete(): void;
}) {
  const { url, helped, notHelped } = article;
  const votes = helped + notHelped;
  const items: MenuItem[] = [
    ...(url === null
      ? []
      : [
          {
            label: t("articleOpen"),
            lead: <Icon name="arrowUpRight" size={16} />,
            onSelect: () => window.open(url, "_blank", "noopener"),
          },
        ]),
    ...(onMove === undefined
      ? []
      : [
          {
            label: t("moveUp"),
            lead: <Icon name="arrowUp" size={16} />,
            ...(busy && { unavailable: t("moveSaving") }),
            onSelect: () => onMove(-1),
          },
          {
            label: t("moveDown"),
            lead: <Icon name="arrowDown" size={16} />,
            ...(busy && { unavailable: t("moveSaving") }),
            onSelect: () => onMove(1),
          },
        ]),
    {
      label: t("delete"),
      lead: <Icon name="trash" size={16} />,
      danger: true,
      onSelect: onDelete,
    },
  ];
  return (
    <li className="item-row tool-row">
      <div className="item-text">
        <strong className="item-name">{article.title}</strong>
        <span className="item-line">
          {article.publishedAt === null ? (
            t("articleDraft")
          ) : (
            <span className="active">{t("articlePublished")}</span>
          )}
          <span>{t("articleUpdated", { time: timeOrDate(article.updatedAt) })}</span>
          {votes > 0 && <span>{t("articleVotes", { helped, votes })}</span>}
        </span>
      </div>
      <div className="item-tools">
        <button
          type="button"
          className="pill small"
          aria-label={t("articleEditLabel", { title: article.title })}
          disabled={busy}
          onClick={onEdit}
        >
          {t("edit")}
        </button>
        <Menu
          label={t("articleMenuLabel", { title: article.title })}
          buttonClass="icon-button"
          items={items}
        >
          <Icon name="dots" size={18} />
        </Menu>
      </div>
    </li>
  );
}

/** A category's heading and its articles, the first ones until Show all. */
function ArticleGroup({
  title,
  isSection = false,
  menu,
  articles,
  row,
}: {
  title: string | null;
  isSection?: boolean;
  menu?: ReactNode;
  articles: ListedArticle[];
  row(article: ListedArticle, ids: string[]): ReactNode;
}) {
  const [showsAll, setShowsAll] = useState(false);
  const shown = showsAll ? articles : articles.slice(0, SHOWN_FIRST);
  const ids = articles.map((one) => one.id);
  const Heading = isSection ? "h4" : "h3";
  return (
    <section className={isSection ? "help-group help-section" : "help-group"}>
      {title !== null && (
        <div className="help-group-head">
          <Heading>{title}</Heading>
          {menu}
        </div>
      )}
      {articles.length === 0 ? (
        <p className="sec-empty">{t("categoryEmpty")}</p>
      ) : (
        <ul className="items">{shown.map((article) => row(article, ids))}</ul>
      )}
      {shown.length < articles.length && (
        <button type="button" className="text-button" onClick={() => setShowsAll(true)}>
          {t("articlesShowAll", { count: articles.length.toLocaleString() })}
        </button>
      )}
    </section>
  );
}

function ArticlesTab({
  api,
  overview,
  articles,
  locale,
  locales,
  action,
  onLocale,
  onOrder,
  onEdit,
  onNew,
  onSettings,
}: {
  api: WorkspaceApi;
  overview: HelpCenterOverview;
  articles: ListedArticle[];
  locale: string;
  locales: string[];
  action: Action;
  onLocale(locale: string): void;
  onOrder(kind: "articles" | "categories", ids: string[]): Promise<void>;
  onEdit(id: string): void;
  onNew(categoryId: string): void;
  onSettings(): void;
}) {
  const [query, setQuery] = useState("");
  const [form, setForm] = useState<CategoryForm | null>(null);
  const [deleting, setDeleting] = useState<
    { kind: "article"; row: ListedArticle } | { kind: "category"; row: HelpCategory } | null
  >(null);
  const { busy, failure, setFailure, run } = action;
  const { center } = overview;
  const mine = byLocale(articles, locale);
  const categories = byLocale(overview.categories, locale);
  const term = query.trim().toLowerCase();
  const isTop = (one: HelpCategory) => one.parentId === null;
  // The IDs come from the rows as they show, so a move waits for the one before it.
  const order = (kind: "articles" | "categories", ids: string[]) => {
    if (!busy) void run(() => onOrder(kind, ids));
  };

  const row = (article: ListedArticle, ids: string[] | null) => (
    <ArticleRow
      key={article.id}
      article={article}
      busy={busy}
      onEdit={() => onEdit(article.id)}
      onMove={ids === null ? undefined : (by) => order("articles", movedIds(ids, article.id, by))}
      onDelete={() => {
        setFailure(null);
        setDeleting({ kind: "article", row: article });
      }}
    />
  );
  const categoryMenu = (category: HelpCategory) => {
    const siblings = categories
      .filter((one) => one.parentId === category.parentId)
      .map((one) => one.id);
    const { url } = category;
    const items: MenuItem[] = [
      {
        label: t("articleNew"),
        lead: <Icon name="plus" size={16} />,
        onSelect: () => onNew(category.id),
      },
      {
        label: t("edit"),
        lead: <Icon name="pencil" size={16} />,
        onSelect: () => setForm({ kind: "edit", category }),
      },
      ...(isTop(category)
        ? [
            {
              label: t("sectionNew"),
              lead: <Icon name="plusCircle" size={16} />,
              onSelect: () => setForm({ kind: "new", parent: category }),
            },
          ]
        : []),
      ...(url === null
        ? []
        : [
            {
              label: t("articleOpen"),
              lead: <Icon name="arrowUpRight" size={16} />,
              onSelect: () => window.open(url, "_blank", "noopener"),
            },
          ]),
      {
        label: t("categoryTranslate"),
        lead: <Icon name="globe" size={16} />,
        onSelect: () => setForm({ kind: "translate", of: category }),
      },
      {
        label: t("moveUp"),
        lead: <Icon name="arrowUp" size={16} />,
        ...(busy && { unavailable: t("moveSaving") }),
        onSelect: () => order("categories", movedIds(siblings, category.id, -1)),
      },
      {
        label: t("moveDown"),
        lead: <Icon name="arrowDown" size={16} />,
        ...(busy && { unavailable: t("moveSaving") }),
        onSelect: () => order("categories", movedIds(siblings, category.id, 1)),
      },
      {
        label: t("delete"),
        lead: <Icon name="trash" size={16} />,
        danger: true,
        onSelect: () => {
          setFailure(null);
          setDeleting({ kind: "category", row: category });
        },
      },
    ];
    return (
      <Menu
        label={t("categoryMenuLabel", { name: category.name })}
        buttonClass="icon-button"
        items={items}
      >
        <Icon name="dots" size={18} />
      </Menu>
    );
  };
  const inCategory = (id: string | null) => mine.filter((one) => one.categoryId === id);
  const loose = inCategory(null);
  const found = mine.filter((one) => one.title.toLowerCase().includes(term));

  return (
    <>
      {center?.isPublic ? (
        <p className="note help-status">
          {t("helpIsPublic")}{" "}
          <a href={center.url} target="_blank" rel="noopener noreferrer">
            {center.url}
          </a>
        </p>
      ) : (
        <p className="note help-status">
          {t("helpNotPublic")}{" "}
          <button type="button" className="text-button" onClick={onSettings}>
            {t("helpPublishLink")}
          </button>
        </p>
      )}
      <div className="saved-reply-tools">
        <div className="search">
          <Icon name="search" size={18} />
          <input
            type="search"
            aria-label={t("articlesSearch")}
            placeholder={t("articlesSearch")}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") setQuery("");
            }}
          />
        </div>
        {locales.length > 1 && (
          <Select
            label={t("helpLanguage")}
            value={locale}
            choices={locales.map((value) => ({ value, label: localeLabel(value) }))}
            onChange={onLocale}
          />
        )}
        <button
          type="button"
          className="pill"
          aria-haspopup="dialog"
          onClick={() => setForm({ kind: "new", parent: null })}
        >
          {t("categoryNew")}
        </button>
      </div>
      {mine.length === 0 && categories.length === 0 ? (
        <p className="sec-empty">{t("articlesNone")}</p>
      ) : term !== "" ? (
        found.length === 0 ? (
          <p className="sec-empty">{t("articlesNoMatch")}</p>
        ) : (
          <ul className="items">{found.slice(0, SHOWN_FIRST).map((one) => row(one, null))}</ul>
        )
      ) : (
        <>
          {categories.filter(isTop).map((category) => (
            <div key={category.id} className="help-category">
              <ArticleGroup
                title={category.name}
                menu={categoryMenu(category)}
                articles={inCategory(category.id)}
                row={row}
              />
              {categories
                .filter((one) => one.parentId === category.id)
                .map((section) => (
                  <ArticleGroup
                    key={section.id}
                    isSection
                    title={section.name}
                    menu={categoryMenu(section)}
                    articles={inCategory(section.id)}
                    row={row}
                  />
                ))}
            </div>
          ))}
          {loose.length > 0 && (
            <ArticleGroup
              title={categories.length === 0 ? null : t("articleNoCategory")}
              articles={loose}
              row={row}
            />
          )}
        </>
      )}
      {articles.length >= ARTICLES_MAX && <StatusNote text="articleLimit" />}
      {form !== null && (
        <CategoryDialog
          api={api}
          form={form}
          locale={locale}
          overview={overview}
          locales={locales}
          onSaved={() => void run(async () => {})}
          onClose={() => setForm(null)}
        />
      )}
      {deleting === null ? (
        <ErrorNote text={failure} />
      ) : (
        <Confirm
          title={t("articleDeleteTitle", {
            title: deleting.kind === "article" ? deleting.row.title : deleting.row.name,
          })}
          text={t(deleting.kind === "article" ? "articleDeleteText" : "categoryDeleteText")}
          confirm={t("delete")}
          disabled={busy}
          onConfirm={() =>
            void run(async () => {
              await (deleting.kind === "article"
                ? api.deleteArticle(deleting.row.id)
                : api.deleteHelpCategory(deleting.row.id));
              setDeleting(null);
            })
          }
          onCancel={() => setDeleting(null)}
        >
          <ErrorNote text={failure} />
        </Confirm>
      )}
    </>
  );
}

/** What readers searched for and did not find, with a start for the article that is missing. */
function SearchesTab({
  api,
  onWrite,
}: {
  api: WorkspaceApi;
  onWrite(title: string, locale: string): void;
}) {
  const searches = useLoad(() => api.helpSearches(), [api]);
  if (searches.data === null) return <Loading failure={searches.failure} />;
  const list = searches.data.searches;
  return (
    <>
      <p className="hint">{t("helpSearchesHelp")}</p>
      {list.length === 0 ? (
        <p className="sec-empty">{t("helpSearchesNone")}</p>
      ) : (
        <ul className="items">
          {list.map((one) => (
            <li key={`${one.locale}/${one.query}`} className="item-row tool-row">
              <div className="item-text">
                <strong className="item-name">{one.query}</strong>
                <span className="item-line">
                  <span>
                    {t(oneOrMany(one.times, "helpSearchedOne", "helpSearchedMany"), {
                      count: one.times.toLocaleString(),
                    })}
                  </span>
                  <span>{t("helpSearchedLast", { time: timeOrDate(one.lastAt) })}</span>
                  <span>{localeLabel(one.locale)}</span>
                </span>
              </div>
              <div className="item-tools">
                <button
                  type="button"
                  className="pill small"
                  aria-label={t("helpWriteLabel", { query: one.query })}
                  onClick={() => onWrite(one.query, one.locale)}
                >
                  {t("helpWrite")}
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

/**
 * Settings > Help center: owners and admins write the articles that visitors read in the chat and
 * on the public help center, and set up its address.
 */
export function HelpCenterPage({ api }: { api: WorkspaceApi }) {
  const overview = useLoad(() => api.helpCenter(), [api]);
  const articles = useLoad(() => api.articles(), [api]);
  const [tab, setTab] = useState<Tab>("articles");
  const [picked, setPicked] = useState<string | null>(null);
  const [editing, setEditing] = useState<ArticleSource | null>(null);
  const reload = () => {
    overview.reload();
    articles.reload();
  };
  const action = useAction(reload);
  const asked = useRef(0);
  if (overview.data === null || articles.data === null) {
    return (
      <Page title={t("pageHelpCenter")}>
        <Loading failure={overview.failure ?? articles.failure} />
      </Page>
    );
  }
  const list = articles.data.articles;
  const known = overview.data;
  const { center, categories, oldPages } = known;
  const spoken = new Set([...list, ...categories].map((one) => one.locale));
  const first = center?.defaultLocale ?? known.suggested.defaultLocale;
  const locales = [...spoken].sort(
    (a, b) => Number(b === first) - Number(a === first) || a.localeCompare(b),
  );
  const locale = picked !== null && spoken.has(picked) ? picked : (locales[0] ?? first);
  const show = (source: ArticleSource | null) => {
    asked.current += 1;
    setEditing(source);
  };
  /** Opens a saved article. One that loads slowly must not replace what the person opened since. */
  const open = (id: string, sourceOf: (article: Article) => ArticleSource) =>
    void action.run(async () => {
      asked.current += 1;
      const mine = asked.current;
      const article = await api.article(id);
      if (asked.current === mine) setEditing(sourceOf(article));
    });
  const edit = (id: string) => open(id, (article) => ({ kind: "edit", article }));
  const write = (title: string, inLocale: string, categoryId: string | null) =>
    show({ kind: "new", title, locale: inLocale, categoryId });

  if (editing !== null) {
    const key =
      editing.kind === "edit"
        ? editing.article.id
        : editing.kind === "translate"
          ? `${editing.of.id}/${editing.locale}`
          : "new";
    return (
      <ArticleEditor
        key={key}
        api={api}
        source={editing}
        overview={known}
        articles={list}
        locales={locales}
        opening={action}
        onOpen={edit}
        // Loaded again, because a save on the way out may have changed it.
        onTranslate={(id, to) => open(id, (of) => ({ kind: "translate", of, locale: to }))}
        onDone={() => {
          action.setFailure(null);
          show(null);
          reload();
        }}
      />
    );
  }
  const tabs: Option<Tab>[] = [
    { value: "articles", label: "helpTabArticles" },
    { value: "design", label: "helpTabDesign" },
    { value: "settings", label: "helpTabSettings" },
    { value: "searches", label: "helpTabSearches" },
    // Only a help center from another tool has old addresses.
    ...(oldPages > 0 ? [{ value: "move", label: "helpTabMove" } as const] : []),
  ];
  return (
    <Page
      title={t("pageHelpCenter")}
      context={t("helpContext")}
      actions={
        list.length < ARTICLES_MAX ? (
          <button
            type="button"
            className="pill dark"
            onClick={() => leave(() => write("", locale, null))}
          >
            <Icon name="plusBold" size={14} />
            {t("articleNew")}
          </button>
        ) : undefined
      }
    >
      <Choices<Tab>
        label={t("pageHelpCenter")}
        variant="tabs"
        value={tab}
        options={tabs}
        // The design may have changes that nobody saved.
        onChange={(next) => leave(() => setTab(next))}
      />
      {tab === "articles" && (
        <ArticlesTab
          api={api}
          overview={known}
          articles={list}
          locale={locale}
          locales={locales}
          action={action}
          onLocale={setPicked}
          onOrder={async (kind, ids) => {
            await api.orderHelp(kind, ids);
            if (kind === "articles") articles.setData({ articles: inOrder(list, ids) });
            else overview.setData({ ...known, categories: inOrder(categories, ids) });
          }}
          onEdit={edit}
          onNew={(categoryId) => write("", locale, categoryId)}
          onSettings={() => setTab("settings")}
        />
      )}
      {tab === "design" && (
        <HelpDesignTab
          api={api}
          overview={known}
          articles={list}
          locales={locales}
          onSaved={overview.setData}
        />
      )}
      {tab === "settings" && (
        <HelpSettingsTab
          api={api}
          overview={known}
          locales={locales}
          onSaved={(next) => {
            overview.setData(next);
            // Each article's address starts with the help center's.
            articles.reload();
          }}
          onReload={reload}
          onMove={() => setTab("move")}
        />
      )}
      {tab === "searches" && (
        <SearchesTab api={api} onWrite={(query, inLocale) => write(query, inLocale, null)} />
      )}
      {tab === "move" && center !== null && (
        <MoveTab
          api={api}
          center={center}
          onSettings={() => setTab("settings")}
          onReload={reload}
        />
      )}
    </Page>
  );
}
