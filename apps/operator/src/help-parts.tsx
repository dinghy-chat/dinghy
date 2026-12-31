/** @jsxImportSource react */
import { useState } from "react";
import type { HelpCenterSettings, WorkspaceApi } from "./api.ts";
import { Icon } from "./icons.tsx";
import { useAction } from "./load.ts";
import { languageName } from "./place.ts";
import { type TextId, t } from "./text.ts";
import { CopyButton, CopyIcon, ErrorNote } from "./ui.tsx";

/** The languages to choose from, next to the ones the help center has already. */
const COMMON_LOCALES =
  "ar bg ca cs da de el en es et fi fr he hi hr hu id it ja ko lt lv ms nb nl pl pt pt-br ro ru sk sl sr sv th tr uk vi zh-cn zh-tw".split(
    " ",
  );

export function localeLabel(locale: string): string {
  try {
    return languageName(locale);
  } catch {
    // An imported help center can have a code that no browser knows.
    return locale;
  }
}

/** The languages as choices by name, without those in `except`. */
export const localeChoices = (inUse: string[], except: string[] = []) =>
  [...new Set([...inUse, ...COMMON_LOCALES])]
    .filter((locale) => !except.includes(locale))
    .map((locale) => ({ value: locale, label: localeLabel(locale) }))
    .sort((a, b) => a.label.localeCompare(b.label));

/** Where readers find a public help center, to open or to share. */
export function HelpAddress({ url }: { url: string }) {
  return (
    <div className="help-address">
      <p>
        <small className="hint">{t("helpIsPublic")}</small>
        <a href={url} target="_blank" rel="noopener noreferrer">
          {url}
          <Icon name="arrowUpRight" size={16} />
        </a>
      </p>
      <CopyButton value={url} label={t("helpCopyAddress")} />
    </div>
  );
}

/** The tools whose help centers can live on an address of the tool's own. */
const TOOL_HOSTS: { host: RegExp; name: TextId; ownDomainHelp: string | null }[] = [
  {
    host: /\.crisp\.help$/,
    name: "importCrisp",
    ownDomainHelp:
      "https://help.crisp.chat/en/article/how-to-setup-a-custom-domain-for-the-knowledge-base-1fkjw73/",
  },
  {
    host: /(?:^|\.)intercom\.help$/,
    name: "importIntercom",
    ownDomainHelp:
      "https://www.intercom.com/help/en/articles/1039696-set-up-a-custom-domain-for-your-help-center",
  },
  {
    host: /\.zendesk\.com$/,
    name: "importZendesk",
    ownDomainHelp:
      "https://support.zendesk.com/hc/en-us/articles/4408838571930-Host-mapping-Changing-the-URL-of-your-help-center",
  },
];

/** The tool that an address of a help center belongs to, if it is not the team's own. */
export function toolAt(url: string) {
  const { host, pathname } = new URL(url);
  const tool = TOOL_HOSTS.find((one) => one.host.test(host));
  return {
    host,
    isToolAddress: tool !== undefined,
    /** In a folder of the team's own site, such as acme.com/help. */
    isInFolder: tool === undefined && pathname !== "/",
    name: t(tool?.name ?? "helpOldTool"),
    ownDomainHelp: tool?.ownDomainHelp ?? null,
  };
}

type Domain = NonNullable<HelpCenterSettings["domain"]>;

/** A DNS record to add, with its name and value to copy, and whether the last check found it. */
export function DnsRecordCard({
  record,
  priority = null,
  isFound,
}: {
  record: { type: string; name: string; value: string };
  /** Only for an MX record. */
  priority?: number | null;
  isFound: boolean | null;
}) {
  const rows = [
    { name: t("helpDnsName"), value: record.name },
    { name: t("helpDnsValue"), value: record.value },
    ...(priority === null ? [] : [{ name: t("dnsPriority"), value: String(priority) }]),
  ];
  return (
    <div className="help-record">
      <p className="help-record-head">
        <b>{t("helpDnsRecord", { type: record.type })}</b>
        {isFound !== null && (
          <span className={isFound ? "chip open" : "chip warn"}>
            {t(isFound ? "helpDnsFound" : "helpDnsMissing")}
          </span>
        )}
      </p>
      <dl>
        {rows.map((row) => (
          <div key={row.name}>
            <dt>{row.name}</dt>
            <dd>
              <code>{row.value}</code>
              <CopyIcon value={row.value} label={t("copyValue", { name: row.name })} />
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

/** Looks for the domain's records, and whether the domain shows the help center here. */
export function useDomainCheck(api: WorkspaceApi, onReload: () => void) {
  const [found, setFound] = useState<Awaited<ReturnType<WorkspaceApi["checkHelpDomain"]>> | null>(
    null,
  );
  const { busy, failure, run } = useAction(onReload);
  return {
    found,
    busy,
    failure,
    check: () => void run(async () => setFound(await api.checkHelpDomain())),
  };
}

/**
 * One of the domain's records, with a check. The TXT record proves the domain and readers notice
 * nothing. The CNAME record moves them here, so it shows only once the domain is proved.
 */
export function DomainRecord({
  type,
  domain,
  status: { found, busy, failure, check },
}: {
  type: "TXT" | "CNAME";
  domain: Domain;
  status: ReturnType<typeof useDomainCheck>;
}) {
  const record = domain.records.find((one) => one.type === type);
  if (record === undefined) return null;
  const isFound = found === null ? null : type === "TXT" ? found.txt : found.cname || found.isLive;
  return (
    <>
      <DnsRecordCard record={record} isFound={isFound} />
      {type === "CNAME" && <p className="hint">{t("helpDnsCloudflare")}</p>}
      <div className="actions">
        <button type="button" className="pill small" disabled={busy} onClick={check}>
          {t(busy ? "helpDnsChecking" : "helpDnsCheck")}
        </button>
      </div>
      {isFound === false && <p className="hint">{t("helpDnsWait")}</p>}
      {type === "CNAME" && isFound && (
        <p className="hint" role="status">
          {t(found?.isLive ? "helpDomainLive" : "helpDomainNotLive", { domain: domain.hostname })}
        </p>
      )}
      <ErrorNote text={failure} />
    </>
  );
}
