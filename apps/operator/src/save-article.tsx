/** @jsxImportSource react */
import { useState } from "react";
import { ARTICLE_TITLE_MAX } from "../../../packages/widget/src/shared.ts";
import type { WorkspaceApi } from "./api.ts";
import { useAction } from "./load.ts";
import { t } from "./text.ts";
import { toast } from "./toast.tsx";
import { Field, FormDialog } from "./ui.tsx";

/** A good reply becomes the draft of a help article, which someone finishes in the help center. */
export function SaveArticleDialog({
  api,
  body,
  onClose,
}: {
  api: WorkspaceApi;
  body: string;
  onClose(): void;
}) {
  const [title, setTitle] = useState("");
  const { busy, failure, run } = useAction(() => toast("articleDraftSaved"));
  return (
    <FormDialog
      title={t("articleFromMessageTitle")}
      help={t("articleFromMessageHelp")}
      failure={failure}
      submitLabel={t("articleSaveDraft")}
      submitDisabled={busy || title.trim() === ""}
      onSubmit={(close) =>
        void run(async () => {
          await api.addArticle({ title, body, isPublished: false });
          close();
        })
      }
      onClose={onClose}
    >
      <Field
        data-autofocus
        label={t("articleTitle")}
        placeholder={t("articleTitlePlaceholder")}
        maxLength={ARTICLE_TITLE_MAX}
        required
        autoComplete="off"
        value={title}
        onChange={setTitle}
      />
    </FormDialog>
  );
}
