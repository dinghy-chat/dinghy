/** @jsxImportSource react */
import type { ReactNode } from "react";
import type { ApiKeyLevel, ReplyMode, WorkspaceApi } from "./api.ts";
import { clockTime } from "./format.ts";
import { Icon } from "./icons.tsx";
import { type TextId, t } from "./text.ts";
import { toast } from "./toast.tsx";
import { Choices, type Option, reasonText } from "./ui.tsx";

/** Drafts only comes first: it is the default, and a person reads each reply before it goes. */
export const REPLY_MODES: Option<ReplyMode>[] = [
  { value: "draft", label: "replyModeDraft" },
  { value: "send", label: "replyModeSend" },
];
export const LEVEL_LABEL: Record<ApiKeyLevel, TextId> = {
  conversations: "apiKeyLevelConversations",
  setup: "apiKeyLevelSetup",
};
const LEVELS: Option<ApiKeyLevel>[] = [
  { value: "conversations", label: LEVEL_LABEL.conversations },
  { value: "setup", label: LEVEL_LABEL.setup },
];
const LEVEL_HELP: Record<ApiKeyLevel, TextId> = {
  conversations: "apiKeyLevelConversationsHelp",
  setup: "apiKeyLevelSetupHelp",
};
const REPLY_MODE_HELP: Record<ReplyMode, TextId> = {
  draft: "replyModeDraftHelp",
  send: "replyModeSendHelp",
};

interface ChoiceProps<T extends string> {
  /** The block's class, which sets its layout on the page. */
  className: string;
  /** The choices span the block. */
  full?: boolean;
  value: T;
  onChange(value: T): void;
  /** More lines under the hint. */
  children?: ReactNode;
}

/** A labeled choice with one line on what the chosen option does. */
function HelpedChoice<T extends string>({
  title,
  options,
  help,
  className,
  full = false,
  value,
  onChange,
  children,
}: ChoiceProps<T> & { title: TextId; options: Option<T>[]; help: Record<T, TextId> }) {
  return (
    <div className={className}>
      {/* The control's own label names it for screen readers. */}
      <span className="setting-label" aria-hidden="true">
        {t(title)}
      </span>
      <Choices<T>
        label={t(title)}
        variant="outlined"
        full={full}
        value={value}
        options={options}
        onChange={onChange}
      />
      <p className="hint">{t(help[value])}</p>
      {children}
    </div>
  );
}

/** The access a new key or a connected app gets. */
export const LevelChoice = (props: ChoiceProps<ApiKeyLevel>) => (
  <HelpedChoice title="apiKeyLevel" options={LEVELS} help={LEVEL_HELP} {...props} />
);

/** Whether a new key's or a connected app's replies wait for a person. */
export const ReplyModeChoice = (props: ChoiceProps<ReplyMode>) => (
  <HelpedChoice title="replyMode" options={REPLY_MODES} help={REPLY_MODE_HELP} {...props} />
);

/**
 * Pauses or resumes every bot of the workspace. The server's workspace.changed event loads the
 * account again in every app, and `onChanged` does it here at once.
 */
export function pauseBots(api: WorkspaceApi, paused: boolean, onChanged: () => void) {
  return api.setBotsPaused(paused).then(
    () => {
      toast(paused ? "botsPausedToast" : "botsResumedToast");
      onChanged();
    },
    (error: unknown) => toast(reasonText(error, "actionFailed"), false),
  );
}

/** The words of a paused banner: the bots', or every campaign's. */
export interface PausedTexts {
  banner: TextId;
  more: TextId;
  short: TextId;
  resume: TextId;
}

const BOTS_PAUSED: PausedTexts = {
  banner: "botsPausedBanner",
  more: "botsPausedBannerMore",
  short: "botsPausedShort",
  resume: "botsResume",
};

/**
 * A line while something is paused, with who paused it and when, such as above every page while
 * the bots are paused. Owners and admins can resume it here. A phone shows the short line.
 */
export function PausedBanner({
  texts = BOTS_PAUSED,
  pausedBy,
  pausedAt,
  onResume,
}: {
  texts?: PausedTexts;
  pausedBy: string | null;
  pausedAt: string | null;
  onResume: (() => void) | null;
}) {
  return (
    <div className="banner bots-banner" role="status">
      <span className="bots-banner-mark" aria-hidden="true">
        <Icon name="pause" size={13} />
      </span>
      <span className="bots-banner-long">
        <b>{t(texts.banner)}</b> {t(texts.more)}
        {pausedBy !== null && pausedAt !== null && (
          <span className="bots-banner-by">
            {" "}
            {t("botsPausedByAt", { name: pausedBy, time: clockTime(pausedAt) })}
          </span>
        )}
      </span>
      <span className="bots-banner-short">{t(texts.short)}</span>
      {onResume !== null && (
        <button type="button" className="pill dark small bots-resume" onClick={onResume}>
          <Icon name="play" size={13} />
          {t(texts.resume)}
        </button>
      )}
    </div>
  );
}
