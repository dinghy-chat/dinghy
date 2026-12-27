import { ApiError, getMe, signOut as requestSignOut } from "./api.ts";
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
