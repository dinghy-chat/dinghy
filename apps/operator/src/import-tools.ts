import type { ImportKind, ImportSourceId } from "./api.ts";
import type { TextId } from "./text.ts";

type ToolField =
  | { kind: "text"; key: string; label: TextId; isSecret: boolean }
  | {
      kind: "file";
      key: string;
      label: TextId;
      hint: TextId;
      accept: string;
      /** `archives` takes several files of any kind, sent in base64, one per line. */
      reads: "text" | "archives";
    };

/** A tool on Settings > Import. A new adapter on the server adds one entry here. */
export interface ImportTool {
  id: ImportSourceId;
  name: TextId;
  /** Its name inside a sentence, such as "Earlier conversations from Crisp". */
  inSentence: TextId;
  /** On the tag of what it brought, such as "From Crisp". */
  from: TextId;
  brings: TextId;
  cannot: TextId;
  kinds: ImportKind[];
  /** How to get the key, in order. */
  steps: TextId[];
  fields: ToolField[];
}

const CSV_FILES = ".csv,text/csv";

export const IMPORT_TOOLS: ImportTool[] = [
  {
    id: "crisp",
    name: "importCrisp",
    inSentence: "importCrispInSentence",
    from: "importFromCrisp",
    brings: "importCrispBrings",
    cannot: "importCrispCannot",
    kinds: ["contacts", "conversations", "labels"],
    steps: ["importCrispStep1", "importCrispStep2", "importCrispStep3"],
    fields: [
      { kind: "text", key: "websiteId", label: "importCrispWebsiteId", isSecret: false },
      { kind: "text", key: "identifier", label: "importCrispIdentifier", isSecret: false },
      { kind: "text", key: "key", label: "importCrispKey", isSecret: true },
    ],
  },
  {
    id: "intercom",
    name: "importIntercom",
    inSentence: "importIntercomInSentence",
    from: "importFromIntercom",
    brings: "importIntercomBrings",
    cannot: "importIntercomCannot",
    kinds: ["contacts", "conversations", "labels"],
    steps: [
      "importIntercomStep1",
      "importIntercomStep2",
      "importIntercomStep3",
      "importIntercomStep4",
    ],
    fields: [
      { kind: "text", key: "workspaceId", label: "importIntercomWorkspaceId", isSecret: false },
      { kind: "text", key: "token", label: "importIntercomToken", isSecret: true },
    ],
  },
  {
    id: "help-scout",
    name: "importHelpScout",
    inSentence: "importHelpScoutInSentence",
    from: "importFromHelpScout",
    brings: "importHelpScoutBrings",
    cannot: "importHelpScoutCannot",
    kinds: ["contacts", "conversations", "labels", "savedReplies"],
    steps: [
      "importHelpScoutStep1",
      "importHelpScoutStep2",
      "importHelpScoutStep3",
      "importHelpScoutStep4",
    ],
    fields: [
      { kind: "text", key: "appId", label: "importHelpScoutAppId", isSecret: false },
      { kind: "text", key: "appSecret", label: "importHelpScoutAppSecret", isSecret: true },
    ],
  },
  {
    id: "front",
    name: "importFront",
    inSentence: "importFrontInSentence",
    from: "importFromFront",
    brings: "importFrontBrings",
    cannot: "importFrontCannot",
    kinds: ["contacts", "conversations", "labels", "savedReplies"],
    steps: ["importFrontStep1", "importFrontStep2", "importFrontStep3"],
    fields: [{ kind: "text", key: "token", label: "importFrontToken", isSecret: true }],
  },
  {
    id: "drift",
    name: "importDrift",
    inSentence: "importDriftInSentence",
    from: "importFromDrift",
    brings: "importDriftBrings",
    cannot: "importDriftCannot",
    kinds: ["conversations", "labels"],
    steps: ["importDriftStep1", "importDriftStep2", "importDriftStep3"],
    fields: [{ kind: "text", key: "token", label: "importDriftToken", isSecret: true }],
  },
  {
    id: "zendesk",
    name: "importZendesk",
    inSentence: "importZendeskInSentence",
    from: "importFromZendesk",
    brings: "importZendeskBrings",
    cannot: "importZendeskCannot",
    kinds: ["contacts", "conversations", "savedReplies", "labels"],
    steps: ["importZendeskStep1", "importZendeskStep2", "importZendeskStep3"],
    fields: [
      { kind: "text", key: "subdomain", label: "importZendeskSubdomain", isSecret: false },
      { kind: "text", key: "email", label: "importZendeskEmail", isSecret: false },
      { kind: "text", key: "token", label: "importZendeskToken", isSecret: true },
    ],
  },
  {
    id: "freshdesk",
    name: "importFreshdesk",
    inSentence: "importFreshdeskInSentence",
    from: "importFromFreshdesk",
    brings: "importFreshdeskBrings",
    cannot: "importFreshdeskCannot",
    kinds: ["contacts", "conversations", "savedReplies", "labels"],
    steps: ["importFreshdeskStep1", "importFreshdeskStep2", "importFreshdeskStep3"],
    fields: [
      { kind: "text", key: "domain", label: "importFreshdeskDomain", isSecret: false },
      { kind: "text", key: "apiKey", label: "importFreshdeskKey", isSecret: true },
    ],
  },
  {
    id: "freshchat",
    name: "importFreshchat",
    inSentence: "importFreshchatInSentence",
    from: "importFromFreshchat",
    brings: "importFreshchatBrings",
    cannot: "importFreshchatCannot",
    kinds: ["contacts"],
    steps: ["importFreshchatStep1", "importFreshchatStep2", "importFreshchatStep3"],
    fields: [
      { kind: "text", key: "apiUrl", label: "importFreshchatApiUrl", isSecret: false },
      { kind: "text", key: "token", label: "importFreshchatToken", isSecret: true },
    ],
  },
  {
    id: "gorgias",
    name: "importGorgias",
    inSentence: "importGorgiasInSentence",
    from: "importFromGorgias",
    brings: "importGorgiasBrings",
    cannot: "importGorgiasCannot",
    kinds: ["contacts", "conversations", "savedReplies", "labels"],
    steps: ["importGorgiasStep1", "importGorgiasStep2", "importGorgiasStep3"],
    fields: [
      { kind: "text", key: "domain", label: "importGorgiasDomain", isSecret: false },
      { kind: "text", key: "email", label: "importGorgiasEmail", isSecret: false },
      { kind: "text", key: "apiKey", label: "importGorgiasKey", isSecret: true },
    ],
  },
  {
    id: "livechat",
    name: "importLivechat",
    inSentence: "importLivechatInSentence",
    from: "importFromLivechat",
    brings: "importLivechatBrings",
    cannot: "importLivechatCannot",
    kinds: ["contacts", "conversations", "labels", "savedReplies"],
    steps: ["importLivechatStep1", "importLivechatStep2", "importLivechatStep3"],
    fields: [
      { kind: "text", key: "accountId", label: "importLivechatAccountId", isSecret: false },
      { kind: "text", key: "token", label: "importLivechatToken", isSecret: true },
    ],
  },
  {
    id: "chatwoot",
    name: "importChatwoot",
    inSentence: "importChatwootInSentence",
    from: "importFromChatwoot",
    brings: "importChatwootBrings",
    cannot: "importChatwootCannot",
    kinds: ["contacts", "conversations", "labels", "savedReplies"],
    steps: ["importChatwootStep1", "importChatwootStep2", "importChatwootStep3"],
    fields: [
      { kind: "text", key: "instanceUrl", label: "importInstanceUrl", isSecret: false },
      { kind: "text", key: "accountId", label: "importChatwootAccountId", isSecret: false },
      { kind: "text", key: "token", label: "importChatwootToken", isSecret: true },
    ],
  },
  {
    id: "papercups",
    name: "importPapercups",
    inSentence: "importPapercupsInSentence",
    from: "importFromPapercups",
    brings: "importPapercupsBrings",
    cannot: "importPapercupsCannot",
    kinds: ["contacts", "conversations", "labels"],
    steps: ["importPapercupsStep1", "importPapercupsStep2", "importPapercupsStep3"],
    fields: [
      { kind: "text", key: "instanceUrl", label: "importInstanceUrl", isSecret: false },
      { kind: "text", key: "apiKey", label: "importPapercupsApiKey", isSecret: true },
    ],
  },
  {
    id: "tidio",
    name: "importTidio",
    inSentence: "importTidioInSentence",
    from: "importFromTidio",
    brings: "importTidioBrings",
    cannot: "importTidioCannot",
    kinds: ["contacts", "conversations"],
    steps: ["importTidioStep1", "importTidioStep2", "importTidioStep3"],
    fields: [
      { kind: "text", key: "clientId", label: "importTidioClientId", isSecret: false },
      { kind: "text", key: "clientSecret", label: "importTidioClientSecret", isSecret: true },
    ],
  },
  {
    id: "tawkto",
    name: "importTawkto",
    inSentence: "importTawktoInSentence",
    from: "importFromTawkto",
    brings: "importTawktoBrings",
    cannot: "importTawktoCannot",
    kinds: ["contacts", "conversations", "labels"],
    steps: ["importTawktoStep1", "importTawktoStep2", "importTawktoStep3", "importTawktoStep4"],
    fields: [
      {
        kind: "file",
        key: "exports",
        label: "importTawktoExports",
        hint: "importTawktoExportsHint",
        accept: ".zip,application/zip,.json,application/json",
        reads: "archives",
      },
    ],
  },
  {
    id: "olark",
    name: "importOlark",
    inSentence: "importOlarkInSentence",
    from: "importFromOlark",
    brings: "importOlarkBrings",
    cannot: "importOlarkCannot",
    kinds: ["contacts"],
    steps: ["importOlarkStep1", "importOlarkStep2"],
    fields: [
      {
        kind: "file",
        key: "transcripts",
        label: "importOlarkTranscripts",
        hint: "importOlarkTranscriptsHint",
        accept: CSV_FILES,
        reads: "text",
      },
    ],
  },
  {
    id: "csv",
    name: "importCsv",
    inSentence: "importCsvInSentence",
    from: "importFromCsv",
    brings: "importCsvBrings",
    cannot: "importCsvCannot",
    kinds: ["contacts", "savedReplies"],
    steps: ["importCsvStep1", "importCsvStep2"],
    fields: [
      {
        kind: "file",
        key: "contacts",
        label: "importCsvContacts",
        hint: "importCsvContactsHint",
        accept: CSV_FILES,
        reads: "text",
      },
      {
        kind: "file",
        key: "savedReplies",
        label: "importCsvSavedReplies",
        hint: "importCsvSavedRepliesHint",
        accept: CSV_FILES,
        reads: "text",
      },
    ],
  },
];

/** The tool by its ID, as an import or an imported row names it. */
export const importTool = (id: string) => IMPORT_TOOLS.find((tool) => tool.id === id);

/** "From Crisp" for a row from a known tool, and nothing for an unknown one. */
export const fromTool = (source: string): TextId | null => importTool(source)?.from ?? null;

/**
 * Everything the tool brings, whether or not Check could count it. A kind that comes from a file of
 * its own, such as a CSV of saved replies, needs that file.
 */
export const offeredKinds = (tool: ImportTool, credential: Record<string, string>) =>
  tool.kinds.filter((kind) =>
    tool.fields.every((field) => field.kind !== "file" || field.key !== kind || !!credential[kind]),
  );
