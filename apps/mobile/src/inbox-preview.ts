import { markdownText } from "../../../packages/widget/src/markdown.ts";
import { t } from "../../operator/src/text.ts";
import type { InboxScope } from "./inbox-groups";
import type { Conversation } from "./types";

/** Short searches filter the rows on the phone. Longer searches have their own server results. */
export const SEARCH_MIN = 3;

export function inboxPaging(
  wanted: string,
  hasMore: boolean,
  offline: boolean,
  scope: InboxScope = "all",
) {
  if (!hasMore) return { notice: null, more: false };
  if (offline) return { notice: "mobileOfflineRows", more: false } as const;
  if (wanted.length >= SEARCH_MIN) return { notice: null, more: false };
  return {
    notice: wanted
      ? "mobileSearchLoaded"
      : scope === "wait"
        ? "mobileWaitConversations"
        : "mobileRecentConversations",
    more: true,
  } as const;
}

export function inboxPreview(message: Conversation["lastMessage"]): string | null {
  if (message === null) return null;
  const text = markdownText(message.body ?? "");
  return text || (message.kind === "text" ? null : t("mobileAttachment"));
}
