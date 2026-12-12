/** @jsxImportSource react */
import { memo, useState } from "react";
import { pickLocale } from "../../../packages/widget/src/locale.ts";
import {
  firstName,
  LOCALES,
  type OutboundButton,
  type TeamFace,
} from "../../../packages/widget/src/shared.ts";
import { renderTemplate } from "../../../packages/widget/src/template.ts";
import type { CampaignDefinition, Me, Member, OperatorAppearance } from "./api.ts";
import { type Language, LOCALE_TEXT, messageIn } from "./campaign-message.tsx";
import { previewAddress } from "./campaign-summary.ts";
import { Icon } from "./icons.tsx";
import { t } from "./text.ts";
import { Choices, type Option } from "./ui.tsx";
import { PreviewFrame, WidgetDrawing } from "./widget-drawing.tsx";

type Device = "desktop" | "phone";

const THEMES: Option<"light" | "dark">[] = [
  { value: "light", label: "themeLight" },
  { value: "dark", label: "themeDark" },
];
/** The lines of the sample page behind the chat, by width in percent. */
const PAGE_LINES = [40, 85, 70, 78, 55];
const DEVICES: Option<Device>[] = [
  { value: "desktop", label: "previewDesktop" },
  { value: "phone", label: "previewPhone" },
];

/**
 * The text as a sample contact reads it: the variables filled with their name, and the others
 * empty, so each `default` shows.
 */
function sampleText(body: string): string {
  if (body === "") return t("campaignPreviewEmpty");
  const sample: Record<string, string> = {
    firstName: t("previewSampleFirstName"),
    name: t("previewSampleName"),
  };
  return renderTemplate(body, (path) => sample[path]);
}

/** Who the visitor sees as the sender: the team, a member, or the member who saves it. */
function senderFace(
  sender: CampaignDefinition["message"]["sender"],
  { me, members, workspace }: { me: Me; members: Member[]; workspace: TeamFace },
): TeamFace {
  if (sender === "team") return workspace;
  const member =
    sender === undefined
      ? undefined
      : members.find((one) =>
          "operatorId" in sender ? one.id === sender.operatorId : one.email === sender.email,
        );
  const face = member ?? me;
  return { id: face.id, name: firstName(face.name), pictureUrl: face.pictureUrl };
}

/**
 * The campaign's message as the widget shows it, over a sample page in a browser, beside the form:
 * in light or dark, in each of its languages, and at a phone's width, where a message for the open
 * chat shows as a card. It draws again only when its own props change.
 */
export const CampaignPreview = memo(function CampaignPreview({
  definition,
  appearance,
  me,
  savedByName,
  members,
  workspace,
  language,
  onLanguage,
}: {
  definition: CampaignDefinition;
  appearance: OperatorAppearance;
  me: Me;
  savedByName: string | null;
  members: Member[];
  /** The workspace's name and logo, for a message from the team. */
  workspace: TeamFace;
  language: Language;
  onLanguage(language: Language): void;
}) {
  const [theme, setTheme] = useState<"light" | "dark">("light");
  const [device, setDevice] = useState<Device>(() =>
    window.matchMedia("(max-width: 760px)").matches ? "phone" : "desktop",
  );
  const { message, presentation } = definition;
  const translated = LOCALES.filter((one) => message.translations?.[one] !== undefined);
  const { body, buttons } = messageIn(message, language);
  const show = device === "phone" && presentation.show === "chat" ? "preview" : presentation.show;
  return (
    <PreviewFrame
      controls={
        <div className="preview-controls">
          <Choices<Device>
            label={t("previewScreen")}
            variant="outlined"
            value={device}
            options={DEVICES}
            onChange={setDevice}
          />
          <Choices<"light" | "dark">
            label={t("previewTheme")}
            variant="outlined"
            value={theme}
            options={THEMES}
            onChange={setTheme}
          />
          {translated.length > 0 && (
            <Choices<Language>
              label={t("campaignLanguages")}
              variant="outlined"
              value={language}
              options={[
                { value: "default", label: "campaignDefaultLanguage" },
                ...translated.map((one) => ({ value: one, label: LOCALE_TEXT[one] })),
              ]}
              onChange={onLanguage}
            />
          )}
        </div>
      }
      note={
        <p className="preview-note">
          <Icon name="user" size={16} />
          {t("previewSampleNote", { name: t("previewSampleFirstName") })}
        </p>
      }
    >
      <div className={device === "phone" ? "browser-frame preview-phone" : "browser-frame"}>
        <div className="browser-bar" aria-hidden="true">
          <span className={device === "phone" ? "phone-island" : "browser-dots"} />
          <span className="browser-address">{previewAddress(definition.trigger)}</span>
        </div>
        <div className="sample-page">
          <div className="sample-lines" aria-hidden="true">
            {PAGE_LINES.map((width) => (
              <span key={width} className="sample-line" style={{ width: `${width}%` }} />
            ))}
          </div>
          <WidgetDrawing
            locale={
              language === "default"
                ? pickLocale(undefined, appearance.language, navigator.languages)
                : language
            }
            appearance={appearance}
            theme={theme}
            // The message shows in place of the sample conversation.
            sample={{ question: "", answer: "", author: workspace }}
            outbound={{
              body: sampleText(body),
              // The same buttons: the server's type spells the kinds another way.
              buttons: buttons as OutboundButton[],
              show,
              author:
                message.sender === undefined && savedByName !== null
                  ? { id: savedByName, name: firstName(savedByName), pictureUrl: null }
                  : senderFace(message.sender, { me, members, workspace }),
            }}
          />
        </div>
      </div>
    </PreviewFrame>
  );
});
