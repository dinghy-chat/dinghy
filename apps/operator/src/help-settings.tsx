/** @jsxImportSource react */
import { useState } from "react";
import type { HelpCenterOverview, HelpCenterSettings, WorkspaceApi } from "./api.ts";
import {
  DEFAULT_LOCALE,
  DnsRecordCard,
  type FoundRecords,
  localeChoices,
  toolAt,
} from "./help-parts.tsx";
import { useAction } from "./load.ts";
import { Confirm, Select } from "./popup.tsx";
import { t } from "./text.ts";
import { toast } from "./toast.tsx";
import { ErrorNote, Field, PageRow, Switch } from "./ui.tsx";

const NAME_MAX = 100;
const SLUG_MAX = 40;
const DOMAIN_MAX = 253;
const FOLDER_MAX = 500;

/** The address with the name typed so far, in place of the saved one at its start or end. */
const addressWith = (url: string, saved: string, typed: string) =>
  url.endsWith(`/${saved}`)
    ? url.slice(0, -saved.length) + typed
    : url.replace(`//${saved}.`, `//${typed}.`);

type Save = (change: Parameters<WorkspaceApi["changeHelpCenter"]>[0]) => Promise<boolean>;

function NameRow({
  known,
  busy,
  save,
}: {
  known: { name: string; slug: string; url: string };
  busy: boolean;
  save: Save;
}) {
  const [name, setName] = useState(known.name);
  const [slug, setSlug] = useState(known.slug);
  const isSame = name.trim() === known.name && slug === known.slug;
  return (
    <PageRow title={t("helpNameTitle")}>
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault();
          void save({ name, slug });
        }}
      >
        <Field
          label={t("helpName")}
          required
          maxLength={NAME_MAX}
          autoComplete="off"
          value={name}
          onChange={setName}
        />
        <Field
          label={t("helpSlug")}
          hint={addressWith(known.url, known.slug, slug)}
          required
          minLength={3}
          maxLength={SLUG_MAX}
          pattern="[a-z0-9][a-z0-9\-]*[a-z0-9]"
          title={t("helpSlugRule")}
          spellCheck={false}
          autoComplete="off"
          value={slug}
          onChange={(value) => setSlug(value.toLowerCase())}
        />
        {slug !== known.slug && <p className="hint">{t("helpSlugChange")}</p>}
        <div className="actions">
          <button
            type="submit"
            className="pill dark"
            disabled={busy || isSame || name.trim() === ""}
          >
            {t("save")}
          </button>
        </div>
      </form>
    </PageRow>
  );
}

function DomainRow({
  api,
  center,
  busy,
  save,
  onReload,
}: {
  api: WorkspaceApi;
  center: HelpCenterSettings | null;
  busy: boolean;
  save: Save;
  onReload(): void;
}) {
  const domain = center?.domain ?? null;
  const [typed, setTyped] = useState("");
  const [found, setFound] = useState<FoundRecords>(null);
  const [isRemoving, setRemoving] = useState(false);
  const check = useAction(onReload);
  return (
    <PageRow
      title={t("helpDomainTitle")}
      help={t("helpDomainHelp")}
      docs={[{ path: "help-center#your-own-domain", text: "helpDomainDocs" }]}
    >
      {domain === null ? (
        <form
          className="stack"
          onSubmit={async (event) => {
            event.preventDefault();
            if (await save({ hostname: typed })) setTyped("");
          }}
        >
          <Field
            label={t("helpDomain")}
            placeholder={t("helpDomainPlaceholder")}
            required
            maxLength={DOMAIN_MAX}
            spellCheck={false}
            autoComplete="off"
            value={typed}
            onChange={setTyped}
          />
          <div className="actions">
            <button type="submit" className="pill dark" disabled={busy || typed.trim() === ""}>
              {t("helpDomainAdd")}
            </button>
          </div>
        </form>
      ) : (
        <div className="stack">
          <p className="help-domain">
            <b>{domain.hostname}</b>
            <span className={domain.isVerified ? "chip open" : "chip warn"}>
              {t(domain.isVerified ? "helpDomainVerified" : "helpDomainWaiting")}
            </span>
          </p>
          {/* The TXT record proves the domain before the switch, and the CNAME record is the switch. */}
          <p className="hint">{t("helpDnsHelp")}</p>
          {domain.records.map((record) => (
            <DnsRecordCard
              key={record.type}
              record={record}
              isFound={found === null ? null : found[record.type === "TXT" ? "txt" : "cname"]}
            />
          ))}
          <div className="actions">
            <button
              type="button"
              className="pill dark"
              disabled={check.busy}
              onClick={() => void check.run(async () => setFound(await api.checkHelpDomain()))}
            >
              {t(check.busy ? "helpDnsChecking" : "helpDnsCheck")}
            </button>
            <button
              type="button"
              className="pill danger-soft"
              disabled={busy}
              onClick={() => setRemoving(true)}
            >
              {t("helpDomainRemove")}
            </button>
          </div>
          {found !== null && !(found.cname && found.txt) && (
            <p className="hint">{t("helpDnsWait")}</p>
          )}
          <ErrorNote text={check.failure} />
        </div>
      )}
      {isRemoving && domain !== null && (
        <Confirm
          title={t("helpDomainRemoveTitle", { domain: domain.hostname })}
          text={t("helpDomainRemoveText", { domain: domain.hostname })}
          confirm={t("helpDomainRemove")}
          disabled={busy}
          onConfirm={async () => {
            await save({ hostname: null });
            setFound(null);
            setRemoving(false);
          }}
          onCancel={() => setRemoving(false)}
        />
      )}
    </PageRow>
  );
}

function FolderRow({
  center,
  defaultUrl,
  busy,
  save,
}: {
  center: HelpCenterSettings | null;
  defaultUrl: string;
  busy: boolean;
  save: Save;
}) {
  const known = center?.folderUrl ?? "";
  const [typed, setTyped] = useState(known);
  return (
    <PageRow
      title={t("helpFolderTitle")}
      help={t("helpFolderHelp")}
      docs={[{ path: "help-center#a-folder-of-your-site", text: "helpFolderDocs" }]}
    >
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault();
          void save({ folderUrl: typed.trim() === "" ? null : typed.trim() });
        }}
      >
        <Field
          label={t("helpFolder")}
          placeholder={t("helpFolderPlaceholder")}
          hint={t("helpFolderHint", { url: defaultUrl })}
          type="url"
          maxLength={FOLDER_MAX}
          autoComplete="off"
          value={typed}
          onChange={setTyped}
        />
        <div className="actions">
          <button type="submit" className="pill dark" disabled={busy || typed.trim() === known}>
            {t("save")}
          </button>
        </div>
      </form>
    </PageRow>
  );
}

/** Help center > Settings: whether it is public, its name and language, and its address. */
export function HelpSettingsTab({
  api,
  overview,
  locales,
  onSaved,
  onReload,
}: {
  api: WorkspaceApi;
  overview: HelpCenterOverview;
  locales: string[];
  onSaved(overview: HelpCenterOverview): void;
  onReload(): void;
}) {
  const { center, suggested } = overview;
  const { busy, failure, setFailure, run } = useAction(() => toast("saved"), {
    400: "helpInvalid",
  });
  const [isAsking, setAsking] = useState(false);
  const save: Save = (change) => run(async () => onSaved(await api.changeHelpCenter(change)));
  const defaultUrl = center?.defaultUrl ?? suggested.url;
  const slug = center?.slug ?? suggested.slug;
  // The old tool can end its address, so the team first needs one of its own.
  const former = center?.formerOrigin ?? null;
  const losesLinks = former !== null && center?.domain == null && center?.folderUrl == null;
  const defaultLocale = center?.defaultLocale ?? locales[0] ?? DEFAULT_LOCALE;
  return (
    <>
      <ErrorNote text={failure} />
      <PageRow title={t("helpPublicTitle")} help={t("helpPublicHelp")}>
        <Switch
          label={t("helpPublic")}
          hint={t("helpPublicHint", { url: center?.url ?? defaultUrl })}
          checked={center?.isPublic ?? false}
          onChange={(isPublic) => {
            setFailure(null);
            if (isPublic && losesLinks) setAsking(true);
            else void save({ isPublic });
          }}
        />
        <Switch
          label={t("helpIndexed")}
          hint={t("helpIndexedHint")}
          checked={center?.isIndexed ?? true}
          onChange={(isIndexed) => void save({ isIndexed })}
        />
        <div className="setting-row">
          <span className="setting-label">{t("helpDefaultLanguage")}</span>
          <Select
            label={t("helpDefaultLanguage")}
            side="end"
            disabled={busy}
            value={defaultLocale}
            choices={localeChoices([...locales, defaultLocale])}
            onChange={(next) => void save({ defaultLocale: next })}
          />
        </div>
      </PageRow>
      {/* A saved name starts the form again from it. */}
      <NameRow
        key={`${center?.name}/${slug}`}
        known={{ name: center?.name ?? suggested.name, slug, url: defaultUrl }}
        busy={busy}
        save={save}
      />
      <DomainRow api={api} center={center} busy={busy} save={save} onReload={onReload} />
      <FolderRow
        key={center?.folderUrl ?? ""}
        center={center}
        defaultUrl={defaultUrl}
        busy={busy}
        save={save}
      />
      {isAsking && former !== null && (
        <Confirm
          title={t("helpLosesLinksTitle")}
          text={t("helpLosesLinksText", { host: toolAt(former).host, tool: toolAt(former).name })}
          confirm={t("helpLosesLinksYes")}
          disabled={busy}
          onConfirm={async () => {
            await save({ isPublic: true });
            setAsking(false);
          }}
          onCancel={() => setAsking(false)}
        />
      )}
    </>
  );
}
