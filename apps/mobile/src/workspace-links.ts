import { t } from "../../operator/src/text.ts";
import type { Me, Session, Workspace } from "./types";

/** Only the destination goes to the browser. It signs in with its own session. */
export function workspaceUrl(origin: string, workspaceId: string, path: string): string {
  const url = new URL(path, origin);
  url.searchParams.set("workspace", workspaceId);
  return url.href;
}

export function workspaceLinks(
  { origin, workspace: { id } }: Session,
  { billing, contact }: Pick<Me, "billing" | "contact">,
  role: Workspace["role"],
  canSetSender: boolean,
) {
  function page(path: string, title: string) {
    return { title, url: workspaceUrl(origin, id, path) };
  }
  const pages = [page("/campaigns", t("campaigns"))];
  if (role !== "member") {
    pages.push(
      page("/settings/workspace", canSetSender ? t("mobileEmailSetup") : t("emailInboxTitle")),
      page("/settings/articles", t("pageHelpCenter")),
      page("/settings/import", t("pageImport")),
      page("/settings/automations", t("pageAutomations")),
      page("/settings/developers", t("pageDevelopers")),
    );
  }
  if (role === "owner") {
    pages.push(page("/settings/history", t("pageHistory")));
    if (billing) pages.push(page("/settings/billing", t("pageBilling")));
  }
  return { pages, chat: contact ? page("/?support=chat", t("chatWithUs")) : null };
}
