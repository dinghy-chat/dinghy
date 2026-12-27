import { ApiError, getMe, type Me, signOut as requestSignOut } from "./api.ts";
import { clearSavedSends } from "./saved-sends.ts";
import { toast } from "./toast.tsx";
import { reasonText } from "./ui.tsx";

export async function currentOperator() {
  try {
    return await getMe();
  } catch (error) {
    // A lost connection or a workspace refusal does not end the browser session.
    if (error instanceof ApiError && error.status === 401) await clearSavedSends();
    return null;
  }
}

// A refresh can overtake a navigation. The newest answer still belongs to the pending address.
export function accountReads(show: (me: Me | null, address: string | null) => void) {
  let latest = 0;
  let address: string | null = null;
  const load = () => {
    const read = ++latest;
    void currentOperator().then((me) => {
      if (latest !== read) return;
      show(me, address);
      address = null;
    });
  };
  return {
    load,
    move(next: string) {
      address = next;
      load();
    },
    cancel() {
      latest++;
      address = null;
    },
  };
}

export async function signOut(onSignedOut: () => void, resumePresence?: () => void) {
  try {
    await requestSignOut();
  } catch (error) {
    resumePresence?.();
    toast(reasonText(error, "signOutFailed"), false);
    return;
  }
  await clearSavedSends();
  onSignedOut();
}
