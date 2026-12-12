/** @jsxImportSource react */
import { useState } from "react";
import type { Contact, ContactSort, WorkspaceApi } from "./api.ts";
import { ContactData, type ContactField } from "./contact-data.tsx";
import { contactFilters, type Shown } from "./contacts-filter.ts";
import { shortDate } from "./format.ts";
import { Icon } from "./icons.tsx";
import { ImportedContactList } from "./imported-contacts.tsx";
import { useLoad, useSettled } from "./load.ts";
import { countryName, flag } from "./place.ts";
import { Popover, Select } from "./popup.tsx";
import { EmptyArt } from "./scene.tsx";
import { TableSkeleton } from "./skeleton.tsx";
import { plural, type TextId, t } from "./text.ts";
import { Avatar, Choices, ErrorNote, failureText, Loading, Page } from "./ui.tsx";
import { ago, avatarLetters, visitorName } from "./visitor.ts";

/**
 * Who the list shows: people with a conversation, also those your server created or messaged, or
 * people from another tool who have not visited yet.
 */
const SHOWN: { value: Shown; label: TextId }[] = [
  { value: "chatted", label: "contactsHasChatted" },
  { value: "everyone", label: "contactsEveryone" },
  { value: "imported", label: "contactsImported" },
];
const SORTS: { value: ContactSort; label: TextId }[] = [
  { value: "lastSeen", label: "sortLastSeen" },
  { value: "firstSeen", label: "sortFirstSeen" },
];

/** A country as a flag and its name, or nothing. */
export function CountryCell({ country }: { country: string | null }) {
  if (country === null) return null;
  return (
    <>
      <span aria-hidden="true">{flag(country)} </span>
      {countryName(country)}
    </>
  );
}

function ContactRow({ contact, onOpen }: { contact: Contact; onOpen(): void }) {
  const name = visitorName(contact);
  return (
    <tr>
      <td>
        <button type="button" className="who-cell contact-open" onClick={onOpen}>
          <Avatar name={name} letters={avatarLetters(contact)} pictureUrl={contact.pictureUrl} />
          <span className="who-lines">
            <b>{name}</b>
            {contact.email !== null && contact.email !== name && <span>{contact.email}</span>}
          </span>
        </button>
      </td>
      <td className="wide-cell">{contact.company}</td>
      <td className="wide-cell">
        <CountryCell country={contact.country} />
      </td>
      <td>
        {contact.lastSeenAt !== null && (
          <time dateTime={contact.lastSeenAt}>{ago(contact.lastSeenAt)}</time>
        )}
      </td>
      <td className="number-cell">{contact.conversationCount}</td>
      <td className="wide-cell">
        <time dateTime={contact.createdAt}>{shortDate(contact.createdAt)}</time>
      </td>
    </tr>
  );
}

function ExportContacts({
  api,
  filters,
  total,
  chattedTotal,
}: {
  api: WorkspaceApi;
  filters: string;
  total: number;
  chattedTotal?: number | undefined;
}) {
  const exportLabel = plural(total, "contactsExportOne", "contactsExportMany");
  return (
    <>
      {total === 0 ? (
        <span className="contact-export hint">
          {plural(total, "contactsMatchesOne", "contactsMatchesMany")}
        </span>
      ) : (
        <a
          className="contact-export pill"
          href={api.contactsExportUrl(filters)}
          download
          aria-label={exportLabel}
        >
          <Icon name="download" size={18} />
          <span>{exportLabel}</span>
          <span className="contact-export-count">{total}</span>
        </a>
      )}
      {filters !== "" && chattedTotal !== undefined && chattedTotal > 0 && (
        <a className="contact-export-all text-button" href={api.contactsExportUrl("")} download>
          {t("contactsExportAll", { count: chattedTotal })}
        </a>
      )}
    </>
  );
}

/** A change of selection gives this component a new key, discarding any outstanding page. */
function ContactList({
  api,
  filters,
  sort,
  onOpen,
}: {
  api: WorkspaceApi;
  filters: string;
  sort: ContactSort;
  onOpen(id: string): void;
}) {
  const {
    data: pages,
    setData,
    failure: loadFailure,
  } = useLoad(() => api.contacts(filters, sort, null), [api, filters, sort]);
  const [failure, setFailure] = useState<TextId | null>(null);
  const [busy, setBusy] = useState(false);
  const more = async () => {
    if (pages?.next == null || busy) return;
    setBusy(true);
    setFailure(null);
    try {
      const page = await api.contacts(filters, sort, pages.next);
      setData({ ...pages, next: page.next, contacts: [...pages.contacts, ...page.contacts] });
    } catch (error) {
      setFailure(failureText(error, {}, "actionFailed"));
    } finally {
      setBusy(false);
    }
  };
  if (pages === null)
    return (
      <Loading failure={loadFailure}>
        <TableSkeleton />
      </Loading>
    );
  return (
    <>
      {pages.total !== undefined && (
        <ExportContacts
          api={api}
          filters={filters}
          total={pages.total}
          chattedTotal={pages.chattedTotal}
        />
      )}
      {pages.contacts.length === 0 ? (
        <div className="nothing empty-boat">
          <EmptyArt />
          <b>{t(filters ? "contactsNone" : "contactsEmpty")}</b>
          {!filters && t("contactsEmptyHint")}
        </div>
      ) : (
        <table className="members contacts">
          <thead>
            <tr>
              <th scope="col">{t("colName")}</th>
              <th scope="col" className="wide-cell">
                {t("colCompany")}
              </th>
              <th scope="col" className="wide-cell">
                {t("colCountry")}
              </th>
              <th scope="col">{t("sortLastSeen")}</th>
              <th scope="col" className="number-cell">
                {t("colConversations")}
              </th>
              <th scope="col" className="wide-cell">
                {t("sortFirstSeen")}
              </th>
            </tr>
          </thead>
          <tbody>
            {pages.contacts.map((contact) => (
              <ContactRow key={contact.id} contact={contact} onOpen={() => onOpen(contact.id)} />
            ))}
          </tbody>
        </table>
      )}
      {pages.next !== null && (
        <button type="button" className="text-button" disabled={busy} onClick={() => void more()}>
          {t("loadMore")}
        </button>
      )}
      <ErrorNote text={failure} />
    </>
  );
}

function FilterChip({ label, remove }: { label: string; remove(): void }) {
  return (
    <button
      type="button"
      className="pill small"
      aria-label={t("contactsRemoveFilter", { label })}
      title={label}
      onClick={remove}
    >
      <span>{label}</span>
      <Icon name="close" size={14} />
    </button>
  );
}

export function ContactsHome({
  api,
  revision,
  open,
}: {
  api: WorkspaceApi;
  revision: number;
  open(id: string): void;
}) {
  const [view, setView] = useState<"people" | "data">("people");
  const [shown, setShown] = useState<Shown>("chatted");
  const [sort, setSort] = useState<ContactSort>("lastSeen");
  const [typed, setTyped] = useState("");
  const [company, setCompany] = useState("");
  const [plan, setPlan] = useState("");
  const [field, setField] = useState<ContactField | null>(null);
  const imported = shown === "imported";
  const filters = contactFilters(shown, typed, company, plan, field);
  const settled = useSettled(filters);
  const showField = (next: ContactField) => {
    setTyped("");
    setCompany("");
    setPlan("");
    setField(next);
    setShown("everyone");
    setView("people");
  };
  return (
    <Page
      title={t("contacts")}
      actions={
        <Choices<"people" | "data">
          label={t("contactsViews")}
          variant="outlined"
          value={view}
          options={[
            { value: "people", label: "contactsPeople" },
            { value: "data", label: "contactDataTab" },
          ]}
          onChange={setView}
        />
      }
    >
      {view === "data" ? (
        <ContactData api={api} onShow={showField} />
      ) : (
        <div className="contacts-directory">
          <div className="search">
            <Icon name="search" size={18} />
            <input
              type="search"
              maxLength={100}
              aria-label={t("contactsSearch")}
              placeholder={t("contactsSearch")}
              title={t(imported ? "contactsImportedSearch" : "contactsSearchPlaceholder")}
              value={typed}
              onChange={(event) => setTyped(event.target.value)}
            />
          </div>
          <div className="contacts-tools">
            <Select<Shown>
              label={t("contactsShown")}
              value={shown}
              choices={SHOWN.map((one) => ({ value: one.value, label: t(one.label) }))}
              onChange={setShown}
              side="end"
            />
            {!imported && (
              <Select<ContactSort>
                label={t("contactsSort")}
                value={sort}
                choices={SORTS.map((one) => ({ value: one.value, label: t(one.label) }))}
                onChange={setSort}
                side="end"
              />
            )}
            {!imported && (
              <Popover
                label={t("contactsFilters")}
                title={t("contactsFilters")}
                buttonClass="pill contact-filters"
                buttonContent={
                  <>
                    <Icon name="filter" size={18} />
                    <span>{t("contactsFilters")}</span>
                  </>
                }
              >
                <label className="identity-field">
                  {t("contactsCompany")}
                  <input
                    type="text"
                    maxLength={100}
                    value={company}
                    onChange={(event) => setCompany(event.target.value)}
                  />
                </label>
                <label className="identity-field">
                  {t("contactsPlan")}
                  <input
                    type="text"
                    maxLength={100}
                    value={plan}
                    onChange={(event) => setPlan(event.target.value)}
                  />
                </label>
              </Popover>
            )}
          </div>
          {!imported && (company.trim() || plan.trim() || field) && (
            <div className="contact-attributes">
              {company.trim() && (
                <FilterChip
                  label={t("contactsCompanyValue", { value: company.trim() })}
                  remove={() => setCompany("")}
                />
              )}
              {plan.trim() && (
                <FilterChip
                  label={t("contactsPlanValue", { value: plan.trim() })}
                  remove={() => setPlan("")}
                />
              )}
              {field && (
                <FilterChip
                  label={t(field.kind === "attribute" ? "contactsAttribute" : "contactsEvent", {
                    name: field.name,
                  })}
                  remove={() => setField(null)}
                />
              )}
            </div>
          )}
          {settled !== filters ? (
            <TableSkeleton />
          ) : imported ? (
            <ImportedContactList
              key={`${revision}:${filters}`}
              api={api}
              filters={filters}
              searching={typed.trim() !== ""}
              actions={(total) => <ExportContacts api={api} total={total} filters={filters} />}
              onOpen={(id) => open(`imported-${id}`)}
            />
          ) : (
            <ContactList
              key={`${revision}:${sort}:${filters}`}
              api={api}
              filters={filters}
              sort={sort}
              onOpen={open}
            />
          )}
        </div>
      )}
    </Page>
  );
}
