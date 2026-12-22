import { MENTIONS_MAX } from "../../../packages/widget/src/shared.ts";

type Named = { id: string; name: string };

// What follows a name that goes on, such as `Anna` in `@Annabel`.
const NAME_GOES_ON = /^[\p{L}\p{N}]/u;

/** Whether the text holds `@name` as a whole name, not the start of a longer one. */
const hasMention = (body: string, name: string) =>
  body
    .split(`@${name}`)
    .slice(1)
    .some((after) => !NAME_GOES_ON.test(after));

/** The text without its whole `@name` mentions. */
function withoutMention(body: string, name: string): string {
  const [first = "", ...rest] = body.split(`@${name}`);
  return rest.reduce(
    (text, after) => `${text}${NAME_GOES_ON.test(after) ? `@${name}` : ""}${after}`,
    first,
  );
}

/**
 * The teammates a note mentions: those whose `@Name` it holds. A name the picker wrote, by `picked`
 * (name to member), or one the note mentioned before an edit keeps its member, so two members with
 * one name stay apart. Only a name typed by hand goes to the first member with that name. Longer
 * names match first, and each match leaves the text, so `@Anna Smith` or `@Jean-Luc` never also
 * mentions Anna or Jean. The server keeps current members only, and alerts each of them.
 */
export function mentionsIn(
  body: string,
  members: Named[],
  picked: ReadonlyMap<string, string>,
  mentionedBefore: string[] = [],
): string[] {
  const known = new Map(
    members
      .filter((member) => mentionedBefore.includes(member.id))
      .map((one) => [one.name, one.id]),
  );
  for (const [name, id] of picked) known.set(name, id);
  const byHand = members.filter((member) => !known.has(member.name));
  const candidates = [...[...known].map(([name, id]) => ({ id, name })), ...byHand];
  let rest = body;
  const mentioned: string[] = [];
  for (const one of candidates.sort((a, b) => b.name.length - a.name.length)) {
    if (!hasMention(rest, one.name)) continue;
    mentioned.push(one.id);
    rest = withoutMention(rest, one.name);
  }
  return mentioned.slice(0, MENTIONS_MAX);
}
