import { plural, t } from "../../operator/src/text.ts";
import { detailRows } from "./contact-logic";

export type VisitorSection = { title: string; rows: [string, string][] };

export function visitorAttributes(attributes: Record<string, unknown> | null): [string, string][] {
  return detailRows({ attributes, userId: null, pageContext: null })
    .filter(({ key }) => key !== "company" && key !== "avatarPath")
    .map(({ key, value }) => [key, value]);
}

/** Share only what the sheet shows, without internal IDs or the rest of the contact record. */
export function visitorText(
  name: string,
  email: string | null,
  sections: VisitorSection[],
  note: string | null,
  chats: string[],
): string {
  const blocks = [email && email !== name ? `${name}\n${email}` : name];
  for (const { title, rows } of sections) {
    blocks.push([title, ...rows.map(([key, value]) => `${key}: ${value}`)].join("\n"));
  }
  if (note) blocks.push(`${t("mobilePrivateNote")}\n${note}`);
  if (chats.length) {
    blocks.push(
      [
        plural(chats.length, "contactOtherConversationsOne", "contactOtherConversationsMany"),
        ...chats,
      ].join("\n"),
    );
  }
  return blocks.join("\n\n");
}
