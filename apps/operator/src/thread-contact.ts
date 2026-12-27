import type { WorkspaceApi } from "./api.ts";
import { useLoad } from "./load.ts";

/** Contact details for the visitor panel. A visitor who signs in can change the contact mid-chat. */
export function useThreadContact(api: WorkspaceApi, contactId: string | null, version: number) {
  // biome-ignore lint/correctness/useExhaustiveDependencies: version asks for a load.
  const contact = useLoad(
    () => (contactId === null ? null : api.contact(contactId)),
    [api, contactId, version],
  );
  const history = useLoad(
    () =>
      contactId === null
        ? null
        : api.contactHistory(contactId).then((found) => ({ visitorId: contactId, found })),
    [api, contactId],
  );
  const onNote = async (note: string | null) => {
    if (contactId === null) return;
    const saved = await api.changeContact(contactId, { note });
    contact.setData((current) => (current?.id === saved.id ? saved : current));
  };
  return {
    contact: contact.data?.id === contactId ? contact.data : null,
    earlier: history.data?.visitorId === contactId ? history.data.found.conversations : null,
    failure: contact.failure ?? history.failure,
    onNote,
  };
}
