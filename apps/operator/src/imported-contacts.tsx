/** @jsxImportSource react */
import { type ReactNode, useState } from "react";
import type { ImportedContact, WorkspaceApi } from "./api.ts";
import { shortDate } from "./format.ts";
import { Icon } from "./icons.tsx";
import { fromTool } from "./import-tools.ts";
import { EarlierCards, ImportedThread } from "./imported.tsx";
import { useLoad } from "./load.ts";
import { Confirm } from "./popup.tsx";
import { EmptyArt } from "./scene.tsx";
import { TableSkeleton } from "./skeleton.tsx";
import { type TextId, t } from "./text.ts";
import { Avatar, DeleteButton, ErrorNote, failureText, Loading } from "./ui.tsx";
import { ContactDetails, hasDetails } from "./visitor-panel.tsx";

/** "Maya Chen", or the email, or "Imported contact". */
export const importedName = (contact: ImportedContact) =>
  contact.name ?? contact.email ?? t("importedContact");

function FromChip({ source }: { source: string }) {
  const from = fromTool(source);
  return from === null ? null : <span className="chip">{t(from)}</span>;
}

/** The imported contacts that match the search, a page at a time. */
export function ImportedContactList({
  api,
  filters,
  searching,
  actions,
  onOpen,
}: {
  api: WorkspaceApi;
  filters: string;
  searching: boolean;
  actions(total: number): ReactNode;
  onOpen(id: string): void;
}) {
  const {
    data: pages,
    setData,
    failure: loadFailure,
  } = useLoad(() => api.importedContacts(filters, null), [api, filters]);
  const [failure, setFailure] = useState<TextId | null>(null);
  const [busy, setBusy] = useState(false);
  const more = async () => {
    if (pages?.next == null || busy) return;
    setBusy(true);
    setFailure(null);
    try {
      const page = await api.importedContacts(filters, pages.next);
      setData({ ...pages, next: page.next, contacts: [...pages.contacts, ...page.contacts] });
    } catch (error) {
      setFailure(failureText(error, {}, "actionFailed"));
    } finally {
      setBusy(false);
    }
  };
  if (pages === null) {
    return (
      <Loading failure={loadFailure}>
        <TableSkeleton />
      </Loading>
    );
  }
  if (pages.contacts.length === 0) {
    return (
      <div className="nothing empty-boat">
        <EmptyArt />
        <b>{t(!searching ? "importedContactsEmpty" : "contactsNone")}</b>
      </div>
    );
  }
  return (
    <>
      {pages.total !== undefined && actions(pages.total)}
      <table className="members contacts">
        <thead>
          <tr>
            <th scope="col">{t("colName")}</th>
            <th scope="col">{t("importedColFrom")}</th>
            <th scope="col" className="wide-cell">
              {t("importedColImported")}
            </th>
          </tr>
        </thead>
        <tbody>
          {pages.contacts.map((contact) => (
            <tr key={contact.id}>
              <td>
                <button
                  type="button"
                  className="who-cell contact-open"
                  onClick={() => onOpen(contact.id)}
                >
                  <Avatar name={importedName(contact)} />
                  <span className="who-lines">
                    <b>{importedName(contact)}</b>
                    {contact.email !== null && contact.name !== null && (
                      <span>{contact.email}</span>
                    )}
                  </span>
                </button>
              </td>
              <td>
                <FromChip source={contact.source} />
              </td>
              <td className="wide-cell">
                <time dateTime={contact.createdAt}>{shortDate(contact.createdAt)}</time>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {pages.next !== null && (
        <button type="button" className="text-button" disabled={busy} onClick={() => void more()}>
          {t("loadMore")}
        </button>
      )}
      <ErrorNote text={failure} />
    </>
  );
}

/** One imported contact: who they are, their details, their earlier conversations and Delete. */
export function ImportedContactView({
  api,
  id,
  canDelete,
  onBack,
  onDeleted,
}: {
  api: WorkspaceApi;
  id: string;
  canDelete: boolean;
  onBack(): void;
  onDeleted(): void;
}) {
  const loaded = useLoad(() => api.importedContact(id), [api, id]);
  const [openId, setOpenId] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [failure, setFailure] = useState<TextId | null>(null);
  const contact = loaded.data?.contacts[0];
  const remove = async () => {
    try {
      await api.deleteImportedContact(id);
      onDeleted();
    } catch (error) {
      setConfirming(false);
      setFailure(failureText(error, {}, "deleteFailed"));
    }
  };
  const back = (
    <button type="button" className="text-button back-link" onClick={onBack}>
      <Icon name="back" size={14} />
      {t("contacts")}
    </button>
  );
  if (loaded.data === null || contact === undefined) {
    return (
      <section className="page contact-page">
        {back}
        <div className="page-body">
          <Loading failure={loaded.failure} />
        </div>
      </section>
    );
  }
  const name = importedName(contact);
  const details = { userId: contact.appUserId, attributes: contact.attributes, pageContext: null };
  return (
    <section className="page contact-page" aria-label={name}>
      {back}
      <header className="contact-hero">
        <span className="avatar-wrap">
          <Avatar name={name} />
        </span>
        <div className="contact-who">
          <div className="contact-name">
            <h2>{name}</h2>
            <FromChip source={contact.source} />
          </div>
          {contact.email !== null && contact.email !== name && (
            <p className="contact-email">{contact.email}</p>
          )}
          <p className="contact-seen">{t("importedNotVisited")}</p>
        </div>
        <div className="contact-actions">
          {canDelete && (
            <DeleteButton label={t("deleteContact")} onClick={() => setConfirming(true)} />
          )}
        </div>
      </header>
      <ErrorNote text={failure} />
      <div className="contact-columns">
        <section className="contact-main" aria-label={t("contactConversations")}>
          {loaded.data.conversations.length === 0 ? (
            <p className="quiet">{t("importedNoConversations")}</p>
          ) : (
            <EarlierCards conversations={loaded.data.conversations} onOpen={setOpenId} />
          )}
        </section>
        {hasDetails(details) && (
          <aside className="contact-side">
            <section className="contact-details" aria-label={t("importedDetails")}>
              <h3>{t("importedDetails")}</h3>
              <ContactDetails {...details} />
            </section>
          </aside>
        )}
      </div>
      {openId !== null && (
        <ImportedThread api={api} conversationId={openId} onClose={() => setOpenId(null)} />
      )}
      {confirming && (
        <Confirm
          title={t("deleteContactTitle", { name })}
          text={t("importedDeleteConfirm")}
          confirm={t("deleteContact")}
          onConfirm={() => void remove()}
          onCancel={() => setConfirming(false)}
        />
      )}
    </section>
  );
}
