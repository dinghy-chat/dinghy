/** @jsxImportSource react */
import {
  type FormEvent,
  type InputHTMLAttributes,
  type MouseEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { EMOJIS, insertEmoji } from "../../../packages/widget/src/emoji.ts";
import { ApiError, type Role } from "./api.ts";
import { Icon, type IconName } from "./icons.tsx";
import { fadeOut, useFadeOut } from "./motion.ts";
import { navigate } from "./nav.ts";
import { countryName, flag } from "./place.ts";
import { PageSkeleton } from "./skeleton.tsx";
import { type TextId, t } from "./text.ts";
import { copy, toast } from "./toast.tsx";

export const ROLE_TEXT: Record<Role, TextId> = {
  owner: "roleOwner",
  admin: "roleAdmin",
  member: "roleMember",
};

/** Answers that mean the same thing wherever they come from, by the server's error code. */
const BY_CODE: Record<string, TextId> = {
  origin_not_allowed: "dashboardAddressMismatch",
  operator_limit: "operatorLimit",
  storage_full: "storageFull",
  suspended: "suspendedRefused",
  read_only: "readOnlyRefused",
  payment_required: "paymentRequiredRefused",
  last_workspace: "deleteWorkspaceOnly",
  billing_unavailable: "billingUnavailable",
  team_changed: "teamChanged",
  email_mismatch: "emailMismatch",
  message_seen: "messageSeen",
  invalid_reply_to: "quoteInvalid",
  invalid_client: "consentInvalidClient",
  invalid_redirect_uri: "consentInvalidRedirect",
  grant_limit: "grantLimit",
  saved_reply_limit: "savedReplyLimit",
  saved_reply_shortcut_taken: "savedReplyShortcutTaken",
  two_factor_unreadable: "twoFactorUnreadable",
  article_limit: "articleLimit",
  category_limit: "categoryLimit",
  language_limit: "helpLanguageLimit",
  translation_exists: "translationExists",
  wrong_language: "wrongLanguage",
  help_name_taken: "helpNameTaken",
  update_check_failed: "updateFailed",
  sender_domain_taken: "senderDomainTaken",
  sender_domain_invalid: "senderDomainInvalid",
  sender_unavailable: "senderUnavailable",
  label_limit: "labelLimit",
  label_name_taken: "labelNameTaken",
  // Only the public demo answers this. See demo-api.ts.
  off_in_demo: "offInDemo",
};

/** The text for the server's reason, or `fallback`, where an action has its own words for a failure. */
export const reasonText = (failure: unknown, fallback: TextId): TextId =>
  (failure instanceof ApiError && failure.code !== null ? BY_CODE[failure.code] : undefined) ??
  fallback;

/**
 * The text for a failed request: by its code, then by its status, then 429 as too many requests.
 * Any other answer reads as a general failure, and a request with no answer (offline, timed out)
 * reads as `noAnswer`.
 */
export function failureText(
  failure: unknown,
  byStatus: Partial<Record<number, TextId>>,
  noAnswer: TextId = "somethingFailed",
): TextId {
  if (!(failure instanceof ApiError)) return noAnswer;
  return (
    (failure.code === null ? undefined : BY_CODE[failure.code]) ??
    byStatus[failure.status] ??
    (failure.status === 429 ? "tooManyRequests" : "somethingFailed")
  );
}

/**
 * A dialog that opens as a modal when it mounts. Escape, a click on the backdrop or `close` from
 * the children closes it, and `onClose` runs once whichever way it went.
 */
export function Modal({
  className = "dialog",
  role,
  labelledBy,
  isClosedByAnyClick = false,
  onClose,
  children,
}: {
  className?: string;
  role?: "alertdialog";
  labelledBy?: string;
  /** Any click closes it, as on an image that fills the screen, not only one on the backdrop. */
  isClosedByAnyClick?: boolean;
  onClose(): void;
  children(close: () => void): ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const attach = useCallback((element: HTMLDialogElement | null) => {
    dialog.current = element;
    return () => {
      dialog.current = null;
      // Its parent took it away open, as after a confirmed change.
      if (element?.open) fadeOut(element);
    };
  }, []);
  useEffect(() => {
    dialog.current?.showModal();
    // A scrollable form can take focus before its first field.
    dialog.current?.querySelector<HTMLElement>("[data-autofocus]")?.focus({ preventScroll: true });
  }, []);
  // Before the dialog closes, as a closed one has nothing left to fade.
  const leave = () => {
    if (dialog.current?.open) fadeOut(dialog.current);
  };
  const close = () => {
    leave();
    dialog.current?.close();
  };
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: Escape closes a dialog.
    <dialog
      ref={attach}
      className={className}
      role={role}
      aria-labelledby={labelledBy}
      onClose={onClose}
      onCancel={(event) => {
        // Escape. A file field inside sends its own.
        if (event.target === event.currentTarget) leave();
      }}
      onClick={(event) => {
        // A click on the backdrop lands on the dialog itself.
        if (isClosedByAnyClick || event.target === event.currentTarget) close();
      }}
    >
      {children(close)}
    </dialog>
  );
}

export function FormDialog({
  title,
  help,
  failure,
  submitLabel,
  submitDisabled = false,
  onSubmit,
  onClose,
  children,
}: {
  title: string;
  help?: string;
  failure: TextId | null;
  submitLabel: string;
  submitDisabled?: boolean;
  onSubmit(close: () => void): void;
  onClose(): void;
  children: ReactNode;
}) {
  const titleId = useId();
  return (
    <Modal labelledBy={titleId} onClose={onClose}>
      {(close) => (
        <form
          className="dialog-body"
          onSubmit={(event) => {
            event.preventDefault();
            onSubmit(close);
          }}
        >
          <h2 id={titleId}>{title}</h2>
          {help && <p className="dialog-text">{help}</p>}
          {children}
          <ErrorNote text={failure} />
          <div className="dialog-actions">
            <button type="button" className="pill" onClick={close}>
              {t("cancel")}
            </button>
            <button type="submit" className="pill dark" disabled={submitDisabled}>
              {submitLabel}
            </button>
          </div>
        </form>
      )}
    </Modal>
  );
}

export function ErrorNote({ text }: { text: TextId | null }) {
  if (text === null) return null;
  // Nothing went wrong: the demo leaves the action out.
  if (text === "offInDemo") return <StatusNote text={text} />;
  return (
    <p className="bad" role="alert">
      {t(text)}
    </p>
  );
}

export function StatusNote({ text }: { text: TextId | null }) {
  if (text === null) return null;
  return (
    <p className="note" role="status">
      {t(text)}
    </p>
  );
}

const IMAGE_TYPES = "image/png,image/jpeg,image/webp";

export interface UploadText {
  upload: TextId;
  replace: TextId;
  remove: TextId;
  preview: TextId;
  tooLarge: TextId;
  /** The formats and the size it takes, where they differ from a logo's. */
  rule?: TextId;
}

/**
 * An image that saves as soon as it is picked or removed: the logo, or an operator's picture. The
 * image shows a success, so only a failure has a note.
 */
export function ImageUpload({
  url,
  text,
  onUpload,
  onRemove,
}: {
  url: string | null;
  text: UploadText;
  onUpload(file: File): Promise<unknown>;
  onRemove(): Promise<unknown>;
}) {
  const picker = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TextId | null>(null);
  const change = async (save: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await save();
    } catch (failure) {
      setError(failureText(failure, { 400: "uploadWrongType", 413: text.tooLarge }));
    } finally {
      setBusy(false);
    }
  };
  const pick = () => picker.current?.click();
  const [dropping, setDropping] = useState(false);
  const fieldId = useId();
  return (
    <>
      <div className="image-upload">
        <span className="image-tile">
          {/* A label of the file field, so a click on the tile picks a file too. It takes a drop. */}
          <label
            htmlFor={fieldId}
            className={`image-slot${url === null ? " empty" : ""}${dropping ? " drop" : ""}`}
            onDragOver={(event) => {
              if (!event.dataTransfer.types.includes("Files")) return;
              event.preventDefault();
              if (!busy) setDropping(true);
            }}
            onDragLeave={() => setDropping(false)}
            onDrop={(event) => {
              setDropping(false);
              const file = event.dataTransfer.files[0];
              if (file === undefined) return;
              event.preventDefault();
              void change(() => onUpload(file));
            }}
          >
            {url === null ? (
              <Icon name="image" size={24} />
            ) : (
              <img src={url} alt={t(text.preview)} />
            )}
          </label>
          {url !== null && (
            <button
              type="button"
              className="image-remove"
              aria-label={t(text.remove)}
              disabled={busy}
              onClick={() => void change(onRemove)}
            >
              <Icon name="trash" size={14} />
            </button>
          )}
        </span>
        <input
          ref={picker}
          id={fieldId}
          type="file"
          disabled={busy}
          accept={IMAGE_TYPES}
          hidden
          aria-label={t(text.upload)}
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            // Cleared, so picking the same file again uploads it again.
            event.currentTarget.value = "";
            if (file !== undefined) void change(() => onUpload(file));
          }}
        />
        <div className="image-side">
          <button type="button" className="pill small" disabled={busy} onClick={pick}>
            {t(url === null ? text.upload : text.replace)}
          </button>
          <small className="image-rule">{t(text.rule ?? "imageRule")}</small>
        </div>
      </div>
      <ErrorNote text={error} />
    </>
  );
}

const COPIED_MS = 2000;

function useCopy(value: string): [done: boolean, copy: () => void] {
  const [done, setDone] = useState(false);
  const write = async () => {
    if (!(await copy(value))) return;
    setDone(true);
    setTimeout(() => setDone(false), COPIED_MS);
  };
  return [done, write];
}

function CopyText({ value }: { value: string }) {
  const [done, copy] = useCopy(value);
  return (
    <button
      type="button"
      className="copy-text"
      title={done ? t("copied") : t("copy")}
      onClick={copy}
    >
      {value}
      {done && <small role="status">{t("copied")}</small>}
    </button>
  );
}

export function CopyIcon({ value, label }: { value: string; label: string }) {
  const [done, copy] = useCopy(value);
  return (
    <button
      type="button"
      className="icon-button copy-icon"
      aria-label={done ? t("copied") : label}
      onClick={copy}
    >
      <Icon name={done ? "check" : "copy"} size={14} />
    </button>
  );
}

export function CopyId({ value, label }: { value: string; label: TextId }) {
  return (
    <p className="copy-id">
      <code title={value}>{value}</code>
      <CopyIcon value={value} label={t("copyValue", { name: t(label) })} />
    </p>
  );
}

export function CopyButton({
  value,
  text = t("copy"),
  label = text,
}: {
  value: string;
  label?: string;
  /** The button's visible words, when the plain "Copy" would not say what it copies. */
  text?: string;
}) {
  const [done, copy] = useCopy(value);
  return (
    <button
      type="button"
      className="pill small copy"
      aria-label={done ? t("copied") : label}
      onClick={copy}
    >
      <Icon name={done ? "check" : "copy"} size={16} />
      {done ? t("copied") : text}
    </button>
  );
}

/** The longest name the server takes, for a workspace or an operator. */
const NAME_MAX_LENGTH = 100;

export function NameField({
  label,
  name,
  autoComplete,
  onSave,
}: {
  label: string;
  /** The saved name, which Save stays off for. */
  name: string;
  autoComplete: "name" | "organization";
  onSave(name: string): Promise<unknown>;
}) {
  const [typed, setTyped] = useState(name);
  const [error, setError] = useState<TextId | null>(null);
  const [busy, setBusy] = useState(false);
  const trimmed = typed.trim();
  const save = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await onSave(trimmed);
      setTyped((current) => (current === typed ? trimmed : current));
      toast("saved");
    } catch (failure) {
      setError(failureText(failure, {}));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="stack" onSubmit={save}>
      <div className="inline-field">
        <input
          aria-label={label}
          value={typed}
          onChange={(event) => {
            setTyped(event.target.value);
            setError(null);
          }}
          required
          maxLength={NAME_MAX_LENGTH}
          autoComplete={autoComplete}
        />
        <button
          type="submit"
          className="pill dark"
          disabled={busy || trimmed === "" || trimmed === name}
        >
          {t("save")}
        </button>
      </div>
      <ErrorNote text={error} />
    </form>
  );
}

export function CopyField({
  hint,
  label,
  copyLabel = label,
  value,
}: {
  hint: string;
  /** The field's name, which the copy button takes too unless it has its own. */
  label: string;
  copyLabel?: string;
  value: string;
}) {
  return (
    <div className="created" role="status">
      <p className="hint">{hint}</p>
      <div className="copy-field">
        <input
          className="mono"
          readOnly
          aria-label={label}
          value={value}
          spellCheck={false}
          autoComplete="off"
          onFocus={(event) => event.target.select()}
        />
        <CopyButton value={value} label={copyLabel} />
      </div>
    </div>
  );
}

/** The dashboard tooltip reads the accessible name of an icon-only button. */
export function DeleteButton({
  label,
  onClick,
  disabled = false,
}: {
  label: string;
  onClick(): void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      className="icon-button quiet-danger"
      aria-label={label}
      onClick={onClick}
      disabled={disabled}
    >
      <Icon name="trash" size={18} />
    </button>
  );
}

export const DOCS_URL = "https://dinghy.chat/docs/";

/** A section of the docs, such as `webhooks#webhooks`, and the words of its link. */
export type Doc = { path: string; text: TextId };

export function DocLink({ path, text }: Doc) {
  return (
    <a className="doc-link" href={`${DOCS_URL}${path}`} target="_blank" rel="noopener noreferrer">
      <Icon name="book" size={15} />
      {t(text)}
    </a>
  );
}

interface FieldProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "onChange"> {
  /** Text, or text with a control in it, such as a name to copy. */
  label: ReactNode;
  /** A short line under the field, which a screen reader reads after the label. */
  hint?: string;
  /** A sentence or two, which a one-line box would cut off on a phone. */
  multiline?: boolean;
  emoji?: boolean;
  value: string;
  onChange(value: string): void;
}

export function Field({
  label,
  hint,
  multiline = false,
  emoji = false,
  value,
  onChange,
  ...input
}: FieldProps) {
  const hintId = useId();
  const controlId = useId();
  const control = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  const describedBy = hint === undefined ? undefined : hintId;
  const box = multiline ? (
    // One line of text that wraps: the server takes no line breaks, so Enter saves as in a box.
    <textarea
      ref={control}
      id={controlId}
      rows={2}
      placeholder={input.placeholder}
      maxLength={input.maxLength}
      aria-describedby={describedBy}
      value={value}
      onChange={(event) => onChange(event.target.value.replace(/[\r\n]+/g, " "))}
      onKeyDown={(event) => {
        if (event.key !== "Enter") return;
        event.preventDefault();
        event.currentTarget.form?.requestSubmit();
      }}
    />
  ) : (
    <input
      {...input}
      ref={control}
      id={controlId}
      aria-describedby={describedBy}
      value={value}
      onChange={(event) => onChange(event.target.value)}
    />
  );
  const note = hint !== undefined && (
    <small className="hint" id={hintId}>
      {hint}
    </small>
  );
  // A label may hold no button, so with the emoji button the label wraps the name alone.
  if (emoji) {
    return (
      <div className="field">
        <label htmlFor={controlId}>
          <span>{label}</span>
        </label>
        <div className="emoji-field">
          {box}
          <EmojiButton
            onPick={(emoji) => {
              if (control.current !== null) onChange(insertEmoji(control.current, emoji));
            }}
          />
        </div>
        {note}
      </div>
    );
  }
  return (
    <label className="field" htmlFor={controlId}>
      <span>{label}</span>
      {box}
      {note}
    </label>
  );
}

/**
 * The field a delete waits for. The value to type sits in the label, where it copies itself, and
 * the text names its place, so each language puts it where its grammar needs it.
 */
export function TypeToConfirm({
  text,
  value,
  typed,
  onChange,
  type,
}: {
  /** A sentence with one placeholder, such as "Type {name} to confirm". */
  text: TextId;
  value: string;
  typed: string;
  onChange(typed: string): void;
  type?: "email";
}) {
  const [before, after = ""] = t(text).split(/\{\w+\}/);
  return (
    <Field
      label={
        <>
          {before}
          <CopyText value={value} />
          {after}
        </>
      }
      type={type}
      value={typed}
      onChange={onChange}
      autoComplete="off"
    />
  );
}

/** The emoji button and its grid. The caller puts the picked emoji where its caret is. */
export function EmojiButton({ onPick }: { onPick(emoji: string): void }) {
  const attach = useFadeOut(useRef<HTMLDivElement>(null));
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLFieldSetElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [open]);
  return (
    <fieldset
      className="emoji-picker"
      aria-label={t("emoji")}
      ref={root}
      onKeyDown={(event) => {
        if (!open || event.key !== "Escape") return;
        // Leave the surrounding dialog open.
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
      }}
    >
      <button
        type="button"
        className="icon-button"
        aria-label={t("emoji")}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <Icon name="smiley" />
      </button>
      {open && (
        <div className="emoji-grid" ref={attach}>
          {EMOJIS.map((emoji) => (
            <button
              key={emoji}
              type="button"
              onClick={() => {
                onPick(emoji);
                setOpen(false);
              }}
            >
              {emoji}
            </button>
          ))}
        </div>
      )}
    </fieldset>
  );
}

/** A click that moves in place: not one that asks for a new tab with a modifier key or button. */
const isPlainClick = (event: MouseEvent<HTMLAnchorElement>) =>
  event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;

/**
 * A link to another screen of the app. It moves in place, as the app's buttons do, and still
 * opens a new tab with a modifier key or the middle button.
 */
export function AppLink({
  href,
  className,
  current = false,
  onOpen = () => navigate(href),
  children,
}: {
  href: string;
  className?: string;
  /** The link to the page on screen, for aria-current. */
  current?: boolean;
  /** What a plain click does in place of loading the page. */
  onOpen?(): void;
  children: ReactNode;
}) {
  return (
    <a
      className={className}
      href={href}
      aria-current={current ? "page" : undefined}
      onClick={(event) => {
        if (!isPlainClick(event)) return;
        event.preventDefault();
        onOpen();
      }}
    >
      {children}
    </a>
  );
}

/**
 * While a screen loads: its skeleton, a settings page's rows unless it gives another one. A failed
 * load says why instead.
 */
export function Loading({
  failure = null,
  children = <PageSkeleton />,
}: {
  failure?: TextId | null;
  children?: ReactNode;
}) {
  if (failure !== null) {
    return (
      <div className="nothing">
        <ErrorNote text={failure} />
      </div>
    );
  }
  return children;
}

const TINT_COUNT = 4;

/** Up to two initials: "Maya Chen" gives "MC", and "maya@example.com" gives "M". */
export function initials(name: string): string {
  const words = name.split(/[\s@._-]+/).filter((word) => word !== "");
  const first = words[0] ?? name;
  const second = name.includes("@") ? undefined : words[1];
  return [first, second]
    .flatMap((word) => [...(word ?? "")].slice(0, 1))
    .join("")
    .toUpperCase();
}

/** A round tile with a picture, or with initials. The same name always gets the same tint. */
export function Avatar({
  name,
  letters,
  pictureUrl = null,
}: {
  name: string;
  letters?: string | undefined;
  pictureUrl?: string | null;
}) {
  if (pictureUrl !== null) return <img className="avatar" src={pictureUrl} alt="" />;
  const sum = [...name].reduce((total, character) => total + (character.codePointAt(0) ?? 0), 0);
  return (
    <span className={`avatar tint-${sum % TINT_COUNT}`} aria-hidden="true">
      {letters ?? initials(name)}
    </span>
  );
}

/**
 * A country's flag in a small round badge, for the bottom corner of an avatar in an `avatar-wrap`.
 * It names the country, so a row that says it nowhere else still does. Nothing for an unknown code.
 */
export function FlagBadge({ country }: { country: string }) {
  const emoji = flag(country);
  if (emoji === "") return null;
  const name = countryName(country);
  return (
    <span className="flag-badge" role="img" aria-label={name} title={name}>
      {emoji}
    </span>
  );
}

/**
 * A short label that shows above its control on hover and on keyboard focus, which a native
 * title does not do for a disabled button. The control names the tip with the given ID when the
 * tip says more than its own label.
 */
export function Tip({ text, children }: { text: string; children(tipId: string): ReactNode }) {
  const id = useId();
  return (
    <span className="tip">
      {children(id)}
      <span className="tip-text" role="tooltip" id={id}>
        {text}
      </span>
    </span>
  );
}

export function Page({
  title,
  context,
  actions,
  children,
}: {
  title: string;
  context?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="page" aria-label={title}>
      <PageHead title={title} context={context} actions={actions} />
      <div className="page-body">{children}</div>
    </section>
  );
}

export type Option<T> = {
  value: T;
  label: TextId;
  icon?: IconName;
  /** A number after the words, such as the open conversations. */
  count?: number | undefined;
};

/**
 * Radio buttons drawn as pills, named by a legend for screen readers. Outlined draws them as one
 * segmented control, and tabs as a row of tabs over a line.
 */
export function Choices<T extends string>({
  label,
  variant,
  full = false,
  describedBy,
  value,
  options,
  onChange,
}: {
  label: string;
  /** Outlined is one segmented control, tabs a row over a line, and pills a row of filled pills. */
  variant?: "outlined" | "tabs" | "pills";
  /** Fills the width, in equal parts. */
  full?: boolean;
  /** The ID of a hint that says more about the choice. */
  describedBy?: string | undefined;
  value: T;
  options: readonly Option<T>[];
  onChange(value: T): void;
}) {
  const name = useId();
  return (
    <fieldset
      className={["choices", variant, full && "full"].filter(Boolean).join(" ")}
      aria-describedby={describedBy}
    >
      <legend className="visually-hidden">{label}</legend>
      {options.map((option) => (
        <label key={option.value}>
          <input
            type="radio"
            name={name}
            checked={value === option.value}
            onChange={() => onChange(option.value)}
          />
          {option.icon !== undefined && <Icon name={option.icon} size={16} />}
          {t(option.label)}
          {option.count !== undefined && <span className="choice-count">{option.count}</span>}
        </label>
      ))}
    </fieldset>
  );
}

export type OptionCard<T> = { value: T; label: TextId; hint: TextId; art: ReactNode };

/**
 * A choice among a few options drawn as cards side by side, such as a campaign's trigger. Each
 * radio is named by its words alone, and described by its help.
 */
export function OptionCards<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: readonly OptionCard<T>[];
  onChange(value: T): void;
}) {
  const name = useId();
  return (
    <fieldset className="option-cards">
      <legend className="visually-hidden">{label}</legend>
      {options.map((option) => (
        <label key={option.value} className="option-card">
          <input
            type="radio"
            className="option-radio"
            name={name}
            aria-labelledby={`${name}-${option.value}`}
            aria-describedby={`${name}-${option.value}-hint`}
            checked={value === option.value}
            onChange={() => onChange(option.value)}
          />
          <span className="option-art" aria-hidden="true">
            {option.art}
          </span>
          <b id={`${name}-${option.value}`}>{t(option.label)}</b>
          <small id={`${name}-${option.value}-hint`}>{t(option.hint)}</small>
        </label>
      ))}
    </fieldset>
  );
}

export function PageHead({
  title,
  context,
  actions,
}: {
  title: string;
  context?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <header className="page-head">
      <div className="page-title">
        <h2>{title}</h2>
        {context !== undefined && <p>{context}</p>}
      </div>
      {actions !== undefined && <div className="page-actions">{actions}</div>}
    </header>
  );
}

/** Use danger for actions that cannot be undone. */
export function PageRow({
  title,
  help,
  docs = [],
  danger = false,
  children,
}: {
  title: ReactNode;
  help?: string | undefined;
  docs?: Doc[];
  danger?: boolean;
  children: ReactNode;
}) {
  return (
    <section className={danger ? "page-row danger-zone" : "page-row"}>
      <div className="page-about">
        <h3>{title}</h3>
        {help !== undefined && <p className="hint">{help}</p>}
        {docs.map((doc) => (
          <DocLink key={doc.path} {...doc} />
        ))}
      </div>
      <div className="page-controls">{children}</div>
    </section>
  );
}

export function SettingRow({
  label,
  hint,
  doc,
  stacked = false,
  children,
}: {
  label: string;
  hint?: string | undefined;
  doc?: Doc | undefined;
  /** The control goes under the label, for a control too wide to share the line. */
  stacked?: boolean;
  /** The control, which names the hint with this ID, so a screen reader reads it too. */
  children(hintId: string | undefined): ReactNode;
}) {
  const hintId = useId();
  return (
    <div className={stacked ? "setting-row setting-stacked" : "setting-row"}>
      <div className="setting-label">
        <span aria-hidden="true">{label}</span>
        {hint !== undefined && (
          <small className="hint" id={hintId}>
            {hint}
          </small>
        )}
        {doc !== undefined && <DocLink path={doc.path} text={doc.text} />}
      </div>
      {children(hint === undefined ? undefined : hintId)}
    </div>
  );
}

export function Switch({
  label,
  hint,
  disabled,
  checked,
  onChange,
}: {
  label: string;
  hint?: string;
  disabled?: boolean;
  checked: boolean;
  onChange(checked: boolean): void;
}) {
  const hintId = useId();
  return (
    <label className="check">
      <span className="setting-label">
        {label}
        {hint !== undefined && (
          <small className="hint" id={hintId}>
            {hint}
          </small>
        )}
      </span>
      {/* Named by the label alone, and described by the hint. */}
      <input
        aria-label={label}
        aria-describedby={hint === undefined ? undefined : hintId}
        type="checkbox"
        disabled={disabled}
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
      />
    </label>
  );
}
