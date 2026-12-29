// Licensed under the Dinghy Enterprise License. See ee/LICENSE.
import { useEffect, useState, useSyncExternalStore } from "react";
import type { Me, WorkspaceApi } from "../../apps/operator/src/api.ts";
import { mailtoHref } from "../../apps/operator/src/format.ts";
import { readStored, store } from "../../apps/operator/src/stored.ts";
import { toast } from "../../apps/operator/src/toast.tsx";
import type { DinghyApi, QueuedCall } from "../../packages/widget/src/shared.ts";

/**
 * "Chat with us" on Dinghy Cloud: Dinghy's own widget, which this server serves, with the operator
 * as a signed-in visitor of Dinghy's workspace. It loads on the first click, and from then on with
 * the app, so a reply shows on the button. The widget's own launcher stays hidden.
 */
const page = window as unknown as { Dinghy?: DinghyApi | { q: QueuedCall[] } };

let hasUnread = false;
/** The widget knows who the operator is. False again after sign-out. */
let isSignedIn = false;
/** Goes up at sign-out, so a token that arrives after it signs nobody in. */
let account = 0;

const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
function setUnread(next: boolean): void {
  hasUnread = next;
  for (const listener of listeners) listener();
}

/** The widget, or its queue of calls while its script loads. */
function widget(): DinghyApi | { q: QueuedCall[] } {
  page.Dinghy ??= { q: [["on", "unread", (count: number) => setUnread(count > 0)]] };
  return page.Dinghy;
}

function addScript(key: string): void {
  if (document.querySelector("script[data-support-chat]") !== null) return;
  const script = document.createElement("script");
  script.src = "/widget/loader.js";
  script.dataset.key = key;
  script.dataset.launcher = "hidden";
  script.dataset.supportChat = "";
  // The next click starts again.
  script.onerror = () => {
    script.remove();
    delete page.Dinghy;
    isSignedIn = false;
    toast("actionFailed", false);
  };
  document.head.append(script);
}

/** Signs the operator in to the widget. False when this server has no support chat. */
async function signIn(api: WorkspaceApi): Promise<boolean> {
  const current = account;
  const { chat } = await api.supportChat();
  if (chat === null) return false;
  if (current !== account) return true;
  // The first token is here already. The widget asks for the next ones.
  let first: string | null = chat.token;
  const token = async () => {
    const next = first ?? (await api.supportChat()).chat?.token;
    first = null;
    if (next === undefined) throw new Error("The support chat is off");
    return next;
  };
  const dinghy = widget();
  if ("q" in dinghy) dinghy.q.push(["identify", token]);
  else dinghy.identify(token);
  isSignedIn = true;
  addScript(chat.key);
  return true;
}

/** At sign-out, so the next person in this browser does not see the chat. */
export function endSupportChat(): void {
  account += 1;
  isSignedIn = false;
  const dinghy = page.Dinghy;
  if (dinghy === undefined) return;
  if ("q" in dinghy) dinghy.q.push(["close"], ["reset"]);
  else {
    dinghy.close();
    dinghy.reset();
  }
  setUnread(false);
}

/** The sidebar button's state and click. Null on a self-hosted server and in the demo. */
export function useSupportChat(api: WorkspaceApi, { id, contact }: Me) {
  const key = `dinghy.support-chat-used.${id}`;
  const [isUsed, setUsed] = useState(() => readStored(key) !== null);
  const unread = useSyncExternalStore(subscribe, () => hasUnread);
  // In another workspace too, whose name goes in the token.
  useEffect(() => {
    // After a failure here, the next click tries again and shows the error.
    if (contact !== null && readStored(key) !== null) void signIn(api).catch(() => {});
  }, [api, contact, key]);
  if (contact === null) return null;

  const open = async () => {
    store(key, "1");
    setUsed(true);
    const started = account;
    try {
      if (!isSignedIn && !(await signIn(api))) {
        location.href = mailtoHref(contact);
        return;
      }
      if (started !== account) return;
      const dinghy = widget();
      if ("q" in dinghy) dinghy.q.push(["open"]);
      else dinghy.toggle();
    } catch {
      toast("actionFailed", false);
    }
  };
  return { isUsed, unread, open: () => void open() };
}
