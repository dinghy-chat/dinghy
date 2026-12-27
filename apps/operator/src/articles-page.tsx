/** @jsxImportSource react */
import { useState } from "react";
import {
  ARTICLE_BODY_MAX,
  ARTICLE_TITLE_MAX,
  ARTICLES_MAX,
} from "../../../packages/widget/src/shared.ts";
import type { Article, ListedArticle, WorkspaceApi } from "./api.ts";
import { LeaveGuard } from "./appearance.tsx";
import { useTextEditor } from "./composer.tsx";
import { timeOrDate } from "./format.ts";
import { Icon } from "./icons.tsx";
import { useAction, useLoad } from "./load.ts";
import { MovingList } from "./moving-list.tsx";
import { Confirm } from "./popup.tsx";
import { t } from "./text.ts";
import { toast } from "./toast.tsx";
import { DeleteButton, ErrorNote, Field, Loading, Page, StatusNote, Switch } from "./ui.tsx";

/**
 * One article, or a new one. A page and not a dialog, because a long text must not go with a click
 * beside it.
 */
function ArticleEditor({
  api,
  article: initial,
  onDone,
}: {
  api: WorkspaceApi;
  article: Article | null;
  onDone(): void;
}) {
  const [article, setArticle] = useState(initial);
  const [title, setTitle] = useState(article?.title ?? "");
  const [body, setBody] = useState(article?.body ?? "");
  const [isPublished, setIsPublished] = useState(article === null || article.publishedAt !== null);
  const { field, linking } = useTextEditor(body, setBody, t("articleBody"));
  const { busy, failure, run } = useAction(() => toast("saved"));
  const unsaved =
    title !== (article?.title ?? "") ||
    body !== (article?.body ?? "") ||
    (article !== null && isPublished !== (article.publishedAt !== null));
  const tooLong = body.length > ARTICLE_BODY_MAX;
  const disabled = busy || linking || tooLong || !unsaved || !title.trim() || !body.trim();
  const save = () =>
    run(async () => {
      const input = { title, body, isPublished };
      const saved = article
        ? await api.changeArticle(article.id, input)
        : await api.addArticle(input);
      // The guard finishes a pending move when this revision becomes clean. Stay keeps its ID.
      setArticle({ ...saved, title, body });
    });
  return (
    <Page title={article ? article.title : t("articleNew")}>
      <LeaveGuard unsaved={unsaved} {...(!disabled && { save })} busy={busy} />
      <form
        className="article-form"
        inert={busy}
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
        <div className="saved-reply-body">
          <span className="setting-label">{t("articleBody")}</span>
          {field}
        </div>
        {tooLong && (
          <p className="bad" role="alert">
            {t("articleTooLong", { limit: ARTICLE_BODY_MAX })}
          </p>
        )}
        <Switch
          label={t("articlePublished")}
          hint={t("articlePublishedHelp")}
          checked={isPublished}
          onChange={setIsPublished}
        />
        <ErrorNote text={failure} />
        <div className="dialog-actions">
          <button type="button" className="pill" disabled={busy} onClick={onDone}>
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

/** Settings > Help articles: owners and admins write what visitors read in the chat. */
export function ArticlesPage({ api }: { api: WorkspaceApi }) {
  const articles = useLoad(() => api.articles(), [api]);
  const [editing, setEditing] = useState<Article | "new" | null>(null);
  const [deleting, setDeleting] = useState<ListedArticle | null>(null);
  const { busy, failure, setFailure, run } = useAction(articles.reload);
  const list = articles.data?.articles;
  const isFull = list !== undefined && list.length >= ARTICLES_MAX;
  if (editing !== null) {
    return (
      <ArticleEditor
        api={api}
        article={editing === "new" ? null : editing}
        onDone={() => {
          setEditing(null);
          articles.reload();
        }}
      />
    );
  }
  return (
    <Page
      title={t("pageArticles")}
      context={t("articlesContext")}
      actions={
        list !== undefined && !isFull ? (
          <button
            type="button"
            className="pill dark"
            disabled={busy}
            onClick={() => setEditing("new")}
          >
            <Icon name="plusBold" size={14} />
            {t("articleNew")}
          </button>
        ) : undefined
      }
    >
      {list === undefined ? (
        <Loading failure={articles.failure} />
      ) : list.length === 0 ? (
        <p className="sec-empty">{t("articlesNone")}</p>
      ) : (
        <MovingList className="items" ids={list.map((article) => article.id)}>
          {list.map((article) => (
            <li key={article.id} className="item-row saved-reply-row">
              <span className="item-ic">
                <Icon name="book" size={20} />
              </span>
              <div className="item-text">
                <strong className="item-name">{article.title}</strong>
                <span className="item-line">
                  {article.publishedAt === null ? (
                    t("articleDraft")
                  ) : (
                    <span className="active">{t("articlePublished")}</span>
                  )}
                  <span>{t("articleUpdated", { time: timeOrDate(article.updatedAt) })}</span>
                </span>
              </div>
              <div className="item-tools">
                <button
                  type="button"
                  className="pill small"
                  aria-label={t("articleEditLabel", { title: article.title })}
                  disabled={busy}
                  onClick={() => void run(async () => setEditing(await api.article(article.id)))}
                >
                  {t("edit")}
                </button>
                <DeleteButton
                  disabled={busy}
                  label={t("articleDeleteLabel", { title: article.title })}
                  onClick={() => {
                    setFailure(null);
                    setDeleting(article);
                  }}
                />
              </div>
            </li>
          ))}
        </MovingList>
      )}
      {isFull && <StatusNote text="articleLimit" />}
      {deleting === null ? (
        <ErrorNote text={failure} />
      ) : (
        <Confirm
          title={t("articleDeleteTitle", { title: deleting.title })}
          text={t("articleDeleteText")}
          confirm={t("delete")}
          disabled={busy}
          onConfirm={() =>
            void run(async () => {
              await api.deleteArticle(deleting.id);
              setDeleting(null);
            })
          }
          onCancel={() => setDeleting(null)}
        >
          <ErrorNote text={failure} />
        </Confirm>
      )}
    </Page>
  );
}
