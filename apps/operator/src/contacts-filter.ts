import type { Condition } from "./api.ts";
import type { ContactField } from "./contact-data.tsx";

export type Shown = "chatted" | "everyone" | "imported";

/** The list and CSV share the same selection. Only the list needs a sort or cursor. */
export function contactFilters(
  shown: Shown,
  q: string,
  company: string,
  plan: string,
  field: ContactField | null,
): string {
  const search = new URLSearchParams();
  if (q.trim()) search.set("q", q.trim());
  if (shown === "imported") {
    search.set("imported", "true");
    return search.toString();
  }
  if (shown === "everyone") search.set("hasChatted", "false");
  const all: Condition[] = [];
  if (company.trim())
    all.push({ field: "attributes.company", op: "contains", value: company.trim() });
  if (plan.trim()) all.push({ field: "attributes.plan", op: "contains", value: plan.trim() });
  if (field)
    all.push({
      field: field.kind === "event" ? `events.${field.name}.lastAt` : `attributes.${field.name}`,
      op: "exists",
    });
  if (all.length) search.set("filter", JSON.stringify({ all }));
  return search.toString();
}
