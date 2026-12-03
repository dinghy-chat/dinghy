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
