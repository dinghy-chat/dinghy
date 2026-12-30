/** @jsxImportSource react */
import { useState } from "react";
import {
  ApiError,
  type Me,
  removePicture,
  requestAccountDelete,
  setPicture,
  updateName,
} from "./api.ts";
import { Icon } from "./icons.tsx";
import { Confirm } from "./popup.tsx";
import { type TextId, t } from "./text.ts";
import { setTheme, type Theme, useTheme } from "./theme.ts";
import { TwoFactorRow } from "./two-factor.tsx";
import {
  Choices,
  ErrorNote,
  failureText,
  ImageUpload,
  NameField,
  type Option,
  Page,
  PageRow,
  TypeToConfirm,
  type UploadText,
} from "./ui.tsx";

const PICTURE_TEXT: UploadText = {
  upload: "pictureUpload",
  replace: "pictureReplace",
  remove: "pictureRemove",
  preview: "picturePreview",
  tooLarge: "pictureTooLarge",
};

export const THEMES = [
  { value: "system", label: "themeSystem", icon: "monitor" },
  { value: "light", label: "themeLight", icon: "sun" },
  { value: "dark", label: "themeDark", icon: "moon" },
] satisfies Option<Theme>[];

/** Light, dark, or the device's own setting. It applies at once, on this device only. */
function ThemeChoice() {
  return <Choices label={t("theme")} value={useTheme()} options={THEMES} onChange={setTheme} />;
}

/**
 * The operator deletes their account. The dialog says what happens to each workspace they alone
 * own: it passes to a teammate, or goes with the account when nobody else is in it. The Profile
 * page shows it, and so does every screen an operator can land on without a workspace.
 */
export function DeleteAccount({
  me,
  onDeleted,
  isQuiet = false,
}: {
  me: Me;
  onDeleted(): void;
  /** A plain text button, for a screen whose main action is another one. */
  isQuiet?: boolean;
}) {
  // A link sent to the account confirms, or the operator types their email.
  const emailAvailable = me.deleteConfirmation === "email";
  const owned = me.workspaces.filter((one) => one.soleOwner);
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<TextId | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setError(null);
    setBusy(true);
    try {
      const { deleted } = await requestAccountDelete(emailAvailable ? undefined : typed.trim());
      if (deleted) {
        onDeleted();
        return;
      }
      setSent(true);
    } catch (failure) {
      // The workspace's own delete has the same code, with words about the workspace.
      const last = failure instanceof ApiError && failure.code === "last_workspace";
      setError(
        last
          ? "deleteAccountLastWorkspace"
          : failureText(failure, { 400: "deleteAccountFailed" }, "deleteAccountFailed"),
      );
    }
    setBusy(false);
  };
  const matches = typed.trim().toLowerCase() === me.email.toLowerCase();
  return (
    <>
      <button
        type="button"
        className={isQuiet ? "text-button" : "pill danger-soft"}
        onClick={() => {
          setTyped("");
          setSent(false);
          setError(null);
          setOpen(true);
        }}
      >
        {!isQuiet && <Icon name="trash" size={17} />}
        {t("deleteAccountOpen")}
      </button>
      {open && (
        <Confirm
          title={t("deleteAccountConfirmTitle")}
          text={t(emailAvailable ? "deleteAccountConfirmEmail" : "deleteAccountConfirmTyped")}
          confirm={t(emailAvailable ? "deleteAccountSend" : "deleteAccountButton")}
          disabled={busy || sent || (!emailAvailable && !matches)}
          onConfirm={() => void submit()}
          onCancel={() => setOpen(false)}
        >
          {owned.length > 0 && (
            <ul className="delete-outcomes">
              {owned.map((one) => (
                <li key={one.workspaceId} className="outcome">
                  <Icon name={one.heir === null ? "trash" : "user"} size={16} />
                  {one.heir === null
                    ? t("deleteAccountWorkspaceGoes", { name: one.name })
                    : t("deleteAccountWorkspacePasses", { name: one.name, heir: one.heir })}
                </li>
              ))}
            </ul>
          )}
          {!emailAvailable && (
            <TypeToConfirm
              text="deleteAccountType"
              value={me.email}
              typed={typed}
              onChange={setTyped}
              type="email"
            />
          )}
          {sent && (
            <p className="note" role="status">
              {t("deleteAccountSent", { email: me.email })}
            </p>
          )}
          <ErrorNote text={error} />
        </Confirm>
      )}
    </>
  );
}

export function ProfilePage({
  me,
  onChanged,
  onAccountDeleted,
}: {
  me: Me;
  onChanged(): void;
  onAccountDeleted(): void;
}) {
  return (
    <Page title={t("pageProfile")} context={t("profileContext")}>
      <h3 className="settings-group">{t("scopeAll")}</h3>
      <PageRow title={t("accountName")} help={t("accountHelp")}>
        <NameField
          label={t("accountName")}
          name={me.name}
          autoComplete="name"
          onSave={async (name) => {
            await updateName(name);
            onChanged();
          }}
        />
      </PageRow>
      <PageRow title={t("email")} help={t("accountEmailHelp")}>
        <input aria-label={t("email")} value={me.email} readOnly />
      </PageRow>
      <PageRow title={t("pictureTitle")} help={t("pictureHelp")}>
        <ImageUpload
          url={me.pictureUrl}
          text={PICTURE_TEXT}
          onUpload={async (file) => {
            await setPicture(file);
            onChanged();
          }}
          onRemove={async () => {
            await removePicture();
            onChanged();
          }}
        />
      </PageRow>
      <PageRow
        title={t("twoFactorTitle")}
        help={t("twoFactorHelp")}
        docs={[{ path: "operator-guide#two-step-sign-in", text: "twoFactorDocsLink" }]}
      >
        <TwoFactorRow me={me} onChanged={onChanged} />
      </PageRow>
      <h3 className="settings-group">{t("scopeBrowser")}</h3>
      <PageRow title={t("theme")} help={t("themeHelp")}>
        <ThemeChoice />
      </PageRow>
      <h3 className="settings-group">{t("permanentActions")}</h3>
      <PageRow
        title={t("deleteAccountTitle")}
        help={t("deleteAccountHelp")}
        docs={[{ path: "operator-guide#delete-your-account", text: "accountDocsLink" }]}
        danger
      >
        <DeleteAccount me={me} onDeleted={onAccountDeleted} />
      </PageRow>
    </Page>
  );
}
