import type { ImportKind, ImportSourceId } from "./api.ts";
import type { TextId } from "./text.ts";

type ToolField =
  | { kind: "text"; key: string; label: TextId; isSecret: boolean }
  | { kind: "file"; key: string; label: TextId; hint: TextId };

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
    id: "csv",
    name: "importCsv",
    inSentence: "importCsvInSentence",
    from: "importFromCsv",
    brings: "importCsvBrings",
    cannot: "importCsvCannot",
    kinds: ["contacts", "savedReplies"],
    steps: ["importCsvStep1", "importCsvStep2"],
    fields: [
      { kind: "file", key: "contacts", label: "importCsvContacts", hint: "importCsvContactsHint" },
      {
        kind: "file",
        key: "savedReplies",
        label: "importCsvSavedReplies",
        hint: "importCsvSavedRepliesHint",
      },
    ],
  },
];

/** The tool by its ID, as an import or an imported row names it. */
export const importTool = (id: string) => IMPORT_TOOLS.find((tool) => tool.id === id);

/** "From Crisp" for a row from a known tool, and nothing for an unknown one. */
export const fromTool = (source: string): TextId | null => importTool(source)?.from ?? null;
