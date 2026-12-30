/** @jsxImportSource react */
import type { HelpCenterSettings } from "./api.ts";
import { languageName } from "./place.ts";
import { type TextId, t } from "./text.ts";
import { CopyIcon } from "./ui.tsx";

/** The languages to choose from, next to the ones the help center has already. */
const COMMON_LOCALES =
  "ar bg ca cs da de el en es et fi fr he hi hr hu id it ja ko lt lv ms nb nl pl pt pt-br ro ru sk sl sr sv th tr uk vi zh-cn zh-tw".split(
    " ",
  );

export const DEFAULT_LOCALE = "en";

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

/** The tool that an address of a help center belongs to. */
export function toolAt(url: string) {
  const { host } = new URL(url);
  const tool = TOOL_HOSTS.find((one) => one.host.test(host));
  return {
    host,
    name: t(tool?.name ?? "helpOldTool"),
    ownDomainHelp: tool?.ownDomainHelp ?? null,
  };
}

/** Which of the domain's records the last check found, or null before one. */
export type FoundRecords = { cname: boolean; txt: boolean } | null;

type DnsRecord = NonNullable<HelpCenterSettings["domain"]>["records"][number];

/** A DNS record to add, with its name and value to copy, and whether the last check found it. */
export function DnsRecordCard({ record, isFound }: { record: DnsRecord; isFound: boolean | null }) {
  const rows = [
    { name: t("helpDnsName"), value: record.name },
    { name: t("helpDnsValue"), value: record.value },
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
