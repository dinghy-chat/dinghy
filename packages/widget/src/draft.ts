import { useEffect, useRef, useState } from "preact/hooks";
import { DRAFT_PREFIX } from "./shared.ts";

function storeDraft(key: string, owner: string, text: string) {
  try {
    if (text) sessionStorage.setItem(key, JSON.stringify([owner, text]));
    else sessionStorage.removeItem(key);
  } catch {
    // The composer still works when the host blocks storage.
  }
}

export function useDraft(publicKey: string, anonymous: boolean, prefill: { text: string } | null) {
  const key = DRAFT_PREFIX + publicKey;
  const [owner, updateOwner] = useState<string | null>(anonymous ? "" : null);
  const currentOwner = useRef(owner);
  currentOwner.current = owner;
  const [draft, setDraft] = useState("");
  const edited = useRef<string | null>(null);
  const pending = useRef<string | null>(null);
  const pageMessage = useRef<string | null>(null);

  useEffect(() => {
    if (owner === null) return;
    if (edited.current !== null) {
      storeDraft(key, owner, edited.current);
      return;
    }
    try {
      const record: unknown = JSON.parse(sessionStorage.getItem(key) ?? "null");
      if (Array.isArray(record) && record[0] === owner && typeof record[1] === "string") {
        pageMessage.current = null;
        setDraft(record[1]);
      } else if (owner && record !== null) {
        sessionStorage.removeItem(key);
      }
    } catch {
      // Storage can be unavailable or hold an old value.
    }
  }, [key, owner]);

  useEffect(() => {
    if (prefill === null) return;
    setDraft((current) => {
      if (current.trim() && current !== pageMessage.current) return current;
      pageMessage.current = prefill.text;
      return prefill.text;
    });
  }, [prefill]);

  function type(text: string) {
    pending.current = null;
    pageMessage.current = null;
    edited.current = text;
    setDraft(text);
    if (owner !== null) storeDraft(key, owner, text);
  }

  return {
    draft,
    preview: edited.current === draft ? draft : "",
    type,
    setOwner(id: string) {
      if (currentOwner.current && currentOwner.current !== id) {
        edited.current = null;
        pending.current = null;
        pageMessage.current = null;
        setDraft("");
      }
      currentOwner.current = id;
      updateOwner(id);
    },
    submitted(id: string) {
      pending.current = id;
      edited.current = draft;
      pageMessage.current = null;
      setDraft("");
      if (currentOwner.current !== null) storeDraft(key, currentOwner.current, draft);
    },
    confirmed(id: string | null) {
      if (id === null || pending.current !== id) return;
      pending.current = null;
      edited.current = "";
      if (currentOwner.current !== null) storeDraft(key, currentOwner.current, "");
    },
  };
}
