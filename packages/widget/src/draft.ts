import { useEffect, useRef, useState } from "preact/hooks";
import { newClientId } from "./compose.ts";
import { DRAFT_PREFIX } from "./shared.ts";

function readDraft(key: string) {
  try {
    const record: unknown = JSON.parse(sessionStorage.getItem(key) ?? "null");
    if (Array.isArray(record) && typeof record[0] === "string" && typeof record[1] === "string") {
      const [owner, text, id] = record;
      return { owner, text, id: typeof id === "string" ? id : null };
    }
  } catch {
    // A host can block storage, and an older widget may have written a different value.
  }
  return null;
}

export function useDraft(publicKey: string, anonymous: boolean, prefill: { text: string } | null) {
  const key = DRAFT_PREFIX + publicKey;
  const [stored] = useState(() => readDraft(key));
  const owner = useRef<string | null>(anonymous ? "" : null);
  const [draft, setDraft] = useState(anonymous && stored?.owner === "" ? stored.text : "");
  const edited = useRef<string | null>(null);
  // A replay can confirm the send before /me confirms who owns the draft.
  const pending = useRef(stored?.id ?? null);
  const pageMessage = useRef<string | null>(null);

  function persist(text: string) {
    if (owner.current === null) return;
    try {
      if (text) sessionStorage.setItem(key, JSON.stringify([owner.current, text, pending.current]));
      else sessionStorage.removeItem(key);
    } catch {
      // The visitor can still type when storage is unavailable.
    }
  }

  useEffect(() => {
    if (prefill === null) return;
    setDraft((current) => {
      if (current.trim() && current !== pageMessage.current) return current;
      pageMessage.current = prefill.text;
      return prefill.text;
    });
  }, [prefill]);

  // A file batch keeps this draft until its uploads finish. Replay can confirm it meanwhile.
  const suggested = pageMessage.current !== null;
  const resendId = suggested || !draft ? null : pending.current;
  return {
    draft,
    preview: edited.current === draft ? draft : "",
    type(text: string) {
      pending.current = null;
      pageMessage.current = null;
      edited.current = text;
      setDraft(text);
      persist(text);
    },
    setOwner(id: string) {
      const previous = owner.current;
      if (previous === id) return;
      owner.current = id;
      if (previous) {
        edited.current = null;
        pending.current = null;
        pageMessage.current = null;
        setDraft("");
        persist("");
      } else if (edited.current !== null) {
        persist(edited.current);
      } else if (stored?.owner === id || (previous === "" && stored?.owner === "")) {
        pageMessage.current = null;
        setDraft(stored.text);
        persist(stored.text);
      } else if (stored) {
        pending.current = null;
        persist("");
      }
    },
    submit() {
      if (resendId !== null && pending.current !== resendId) return null;
      const id = resendId ?? newClientId();
      setDraft("");
      pageMessage.current = null;
      if (!suggested) {
        pending.current = id;
        edited.current = draft;
        persist(draft);
      }
      return id;
    },
    confirmed(id: string | null) {
      if (id === null || pending.current !== id) return;
      pending.current = null;
      edited.current = "";
      if (pageMessage.current === null) setDraft("");
      persist("");
    },
  };
}
