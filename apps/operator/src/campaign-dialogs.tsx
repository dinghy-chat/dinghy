/** @jsxImportSource react */
import { type ReactNode, useId, useState } from "react";
import { CAMPAIGN_NAME_MAX } from "../../../packages/widget/src/shared.ts";
import type { CampaignDefinition, Member, OutboundStatusReason } from "./api.ts";
import { definitionJson, deliveryMessages, upsertCode } from "./campaign-draft.ts";
import { senderWords } from "./campaign-overview.tsx";
import {
  asLine,
  changedParts,
  deliveryParts,
  goalWords,
  qualification,
  rulesParts,
  showWords,
  triggerWords,
  whoLines,
} from "./campaign-summary.ts";
import { sendCode } from "./campaign-trigger.tsx";
import { CodeBlock } from "./install.tsx";
import { reasonText } from "./outbound.tsx";
import { type TextId, t } from "./text.ts";
import { Choices, Field, FormDialog, Modal } from "./ui.tsx";

const SDK_PACKAGE = "@dinghy-chat/sdk";
const SDK_URL = "https://www.npmjs.com/package/@dinghy-chat/sdk";

/** "Copy as code": the JSON, and the SDK calls that keep it in a repository and send it. */
export function CodeDialog({
  definition,
  onClose,
}: {
  definition: CampaignDefinition;
  onClose(): void;
}) {
  const [shown, setShown] = useState<"json" | "sdk">("json");
  const titleId = useId();
  const [before, after] = t("campaignCodeHelp").split("{sdk}");
  const sdk =
    definition.trigger.type === "api"
      ? `${upsertCode(definition)}\n\n${sendCode(definition.key)}`
      : upsertCode(definition);
  return (
    <Modal className="dialog code-dialog" labelledBy={titleId} onClose={onClose}>
      {(close) => (
        <div className="dialog-body">
          <h2 id={titleId}>{t("campaignCode")}</h2>
          <p className="dialog-text">
            {before}
            <a href={SDK_URL} target="_blank" rel="noopener noreferrer">
              {SDK_PACKAGE}
            </a>
            {after}
          </p>
          <Choices<"json" | "sdk">
            label={t("campaignCode")}
            variant="tabs"
            value={shown}
            options={[
              { value: "json", label: "campaignCodeJson" },
              { value: "sdk", label: "campaignCodeSdk" },
            ]}
            onChange={setShown}
          />
          {shown === "json" ? (
            <CodeBlock value={definitionJson(definition)} language="json" title="JSON" />
          ) : (
            <CodeBlock value={sdk} language="ts" title={SDK_PACKAGE} />
          )}
          <div className="dialog-actions">
            <button type="button" className="pill dark" onClick={close}>
              {t("done")}
            </button>
          </div>
        </div>
      )}
    </Modal>
  );
}

/** What "Send a test to me" did, and the rule that would hold a real message now. */
export function TestDialog({
  blockedBy,
  conversationId,
  onOpenConversation,
  onClose,
}: {
  blockedBy: OutboundStatusReason | null;
  conversationId: string | null;
  onOpenConversation(id: string): void;
  onClose(): void;
}) {
  const titleId = useId();
  return (
    <Modal labelledBy={titleId} onClose={onClose}>
      {(close) => (
        <div className="dialog-body">
          <h2 id={titleId}>{t("campaignTestSent")}</h2>
          <p className="dialog-text">{t("campaignTestSentHelp")}</p>
          <p className="note" role="status">
            {blockedBy === null
              ? t("campaignTestClear")
              : t("campaignTestBlocked", { rule: reasonText(blockedBy) })}
          </p>
          <div className="dialog-actions">
            <button type="button" className="pill" onClick={close}>
              {t("close")}
            </button>
            {conversationId !== null && (
              <button
                type="button"
                className="pill dark"
                onClick={() => onOpenConversation(conversationId)}
              >
                {t("contactOpenConversation")}
              </button>
            )}
          </div>
        </div>
      )}
    </Modal>
  );
}

/** One part of the campaign: its name, then what it does. */
const Part = ({ title, children }: { title: string; children: ReactNode }) => (
  <div>
    <dt>{title}</dt>
    <dd>{children}</dd>
  </div>
);

const Lines = ({ lines }: { lines: string[] }) => lines.map((line) => <p key={line}>{line}</p>);

export function GoLiveDialog({
  before,
  saver,
  members,
  definition,
  onConfirm,
  onClose,
}: {
  definition: CampaignDefinition;
  before: CampaignDefinition | null;
  saver: string;
  members: Member[];
  onConfirm(): void;
  onClose(): void;
}) {
  const titleId = useId();
  const { audience, trigger, presentation, rules } = definition;
  const recipients =
    trigger.type === "api" ? { who: t("campaignCodeRecipients"), rules: [] } : whoLines(audience);
  const senders = [
    ...new Set(
      deliveryMessages(definition).map(({ sender }) =>
        sender === undefined ? t("campaignSaver", { saver }) : senderWords(sender, members),
      ),
    ),
  ];
  return (
    <Modal className="dialog campaign-launch" labelledBy={titleId} onClose={onClose}>
      {(close) => (
        <div className="dialog-body">
          <h2 id={titleId}>
            {t(before === null ? "campaignLiveTitle" : "campaignApplyTitle", {
              name: definition.name,
            })}
          </h2>
          {before !== null && (
            <p className="dialog-text">
              {t("campaignChanged", { parts: changedParts(before, definition) })}
            </p>
          )}
          <dl className="campaign-confirm">
            <Part title={t("campaignSender")}>{senders.join(", ")}</Part>
            <Part title={t("stepWho")}>
              <p>{recipients.who}</p>
              {recipients.rules.length > 0 && (
                <ul>
                  {recipients.rules.map((rule) => (
                    <li key={rule}>{rule}</li>
                  ))}
                </ul>
              )}
            </Part>
            <Part title={t("stepWhen")}>
              <p>{asLine(triggerWords(trigger))}</p>
              <p className="hint">{qualification(trigger)}</p>
            </Part>
            <Part title={t("campaignShow")}>{asLine(showWords(presentation))}</Part>
            <Part title={t("campaignRules")}>
              <Lines lines={rulesParts(rules).map(asLine)} />
            </Part>
            <Part title={t("campaignDelivery")}>
              <Lines lines={deliveryParts(definition).map(asLine)} />
            </Part>
            {rules.goal && <Part title={t("campaignGoal")}>{goalWords(rules.goal)}</Part>}
          </dl>
          <p className="dialog-text">
            {t(before === null ? "campaignLiveText" : "campaignLiveNote")}
          </p>
          <div className="dialog-actions">
            <button type="button" className="pill" onClick={close}>
              {t("cancel")}
            </button>
            <button type="button" className="pill dark" onClick={onConfirm}>
              {t(before === null ? "campaignGoLive" : "campaignApply")}
            </button>
          </div>
        </div>
      )}
    </Modal>
  );
}

/** A new name for a campaign. Its key stays, because code may use it. */
export function RenameDialog({
  name,
  live,
  usesSaver,
  onSave,
  onClose,
}: {
  name: string;
  live: boolean;
  usesSaver: boolean;
  /** Answers why the save failed, or null. */
  onSave(name: string): Promise<TextId | null>;
  onClose(): void;
}) {
  const [typed, setTyped] = useState(name);
  const [busy, setBusy] = useState(false);
  const disabled = busy || typed.trim() === "";
  const [failure, setFailure] = useState<TextId | null>(null);
  return (
    <FormDialog
      title={t("campaignRenameTitle")}
      help={t("campaignRenameHelp")}
      failure={failure}
      submitLabel={t(live ? "campaignApply" : "save")}
      submitDisabled={disabled}
      onSubmit={(close) => {
        if (disabled) return;
        setBusy(true);
        void onSave(typed.trim()).then((refused) => {
          if (refused === null) return close();
          setFailure(refused);
          setBusy(false);
        });
      }}
      onClose={onClose}
    >
      {usesSaver && <strong>{t("campaignRenameSender")}</strong>}
      <Field
        label={t("campaignName")}
        required
        disabled={busy}
        maxLength={CAMPAIGN_NAME_MAX}
        value={typed}
        onChange={setTyped}
      />
    </FormDialog>
  );
}
