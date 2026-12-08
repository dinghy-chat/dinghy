import { useCallback, useRef, useState } from "react";

/** An unsent message, and whether it is a note, so a note never comes back as a reply. */
export interface Draft {
  text: string;
  isNote: boolean;
  /** The links whose card the operator removed from this draft. */
  removedLinks?: string[];
}

export const NO_DRAFT: Draft = { text: "", isNote: false };

type Drafts = Record<string, Draft>;

const isDraft = (value: unknown): value is Draft =>
  typeof value === "object" &&
  value !== null &&
  typeof (value as Draft).text === "string" &&
  typeof (value as Draft).isNote === "boolean" &&
  ((value as Draft).removedLinks?.every((link) => typeof link === "string") ?? true);

// sessionStorage, so a reload of the tab keeps them and a closed tab drops them. It throws in some
// private windows and with blocked site data, and then the drafts last until the page reloads.
function readDrafts(key: string): Drafts {
  try {
    const parsed: unknown = JSON.parse(sessionStorage.getItem(key) ?? "{}");
    if (typeof parsed !== "object" || parsed === null) return {};
    return Object.fromEntries(Object.entries(parsed).filter(([, value]) => isDraft(value)));
  } catch {
    return {};
  }
}

function writeDrafts(key: string, drafts: Drafts) {
  try {
    if (Object.keys(drafts).length === 0) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, JSON.stringify(drafts));
  } catch {
    // Kept in memory only.
  }
}

/** The drafts with one conversation's draft set, or removed when it is an empty reply. */
export function withDraft(drafts: Drafts, conversationId: string, draft: Draft): Drafts {
  const { [conversationId]: _, ...rest } = drafts;
  // An empty note stays, so the Note tab stays chosen.
  return draft.text === "" && !draft.isNote ? rest : { ...rest, [conversationId]: draft };
}

/**
 * The operator's unsent replies and notes by conversation, in this workspace. A change is stored
 * before `setDraft` returns, not in an effect after the render, so a draft saved as the page goes
 * reaches sessionStorage.
 */
export function useDrafts(operatorId: string, workspaceId: string) {
  const key = `dinghy:drafts:${operatorId}:${workspaceId}`;
  const [drafts, setDrafts] = useState(() => readDrafts(key));
  const latest = useRef(drafts);
  const setDraft = useCallback(
    (conversationId: string, draft: Draft) => {
      latest.current = withDraft(latest.current, conversationId, draft);
      writeDrafts(key, latest.current);
      setDrafts(latest.current);
    },
    [key],
  );
  return [drafts, setDraft] as const;
}

/**
 * How long the composer waits after a key before it saves the draft. Saving renders the whole
 * Inbox and writes sessionStorage, so it waits for a pause in the typing.
 */
export const DRAFT_SAVE_MS = 250;

/**
 * Saves the latest text once DRAFT_SAVE_MS pass with no newer one. `flush` saves a waiting text
 * at once, as when the composer closes or the page goes, and `cancel` drops it, as when a send
 * empties the box.
 */
export function laterSave(save: (text: string) => void) {
  let waiting: string | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cancel = () => {
    clearTimeout(timer);
    waiting = null;
  };
  const flush = () => {
    const text = waiting;
    cancel();
    if (text !== null) save(text);
  };
  const queue = (text: string) => {
    clearTimeout(timer);
    waiting = text;
    timer = setTimeout(flush, DRAFT_SAVE_MS);
  };
  return { queue, flush, cancel };
}
