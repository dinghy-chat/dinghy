/** @jsxImportSource react */
import { useId, useState } from "react";
import { Icon } from "./icons.tsx";
import type { ImportTool } from "./import-tools.ts";
import { t } from "./text.ts";
import { DeleteButton, ErrorNote, Field } from "./ui.tsx";

type ToolField = ImportTool["fields"][number];

export function FailureNote({ text }: { text: string | null }) {
  if (text === null) return null;
  if (text === t("offInDemo")) return <ErrorNote text="offInDemo" />;
  return (
    <p className="bad" role="alert">
      {text}
    </p>
  );
}

export function ConnectionField({
  field,
  value,
  onChange,
}: {
  field: Extract<ToolField, { kind: "text" }>;
  value: string;
  onChange(value: string): void;
}) {
  const [visible, setVisible] = useState(false);
  const label = t(field.label);
  return (
    <div className="import-input">
      <Field
        label={label}
        type={field.isSecret && !visible ? "password" : "text"}
        autoComplete="off"
        spellCheck={false}
        autoCapitalize="none"
        value={value}
        onChange={onChange}
      />
      {field.isSecret && (
        <button
          type="button"
          className="icon-button"
          aria-label={t(visible ? "importHideField" : "importShowField", { label })}
          onClick={() => setVisible(!visible)}
        >
          <Icon name={visible ? "eyeOff" : "eye"} size={18} />
        </button>
      )}
    </div>
  );
}

export function FileField({
  field,
  files,
  disabled,
  onChange,
}: {
  field: Extract<ToolField, { kind: "file" }>;
  files: File[];
  disabled: boolean;
  onChange(files: File[]): void;
}) {
  const id = useId();
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const multiple = field.reads === "archives";
  const choose = (next: File[]) => {
    setDragging(false);
    if (!next.length) return;
    if (!multiple && next.length > 1) {
      onChange([]);
      setError(t("importOneFile"));
      return;
    }
    const extensions = field.accept.split(",").filter((type) => type.startsWith("."));
    if (next.some((file) => !extensions.some((ext) => file.name.toLowerCase().endsWith(ext)))) {
      onChange([]);
      setError(t("importWrongFormat", { formats: extensions.join(", ") }));
      return;
    }
    setError(null);
    onChange(next);
  };
  return (
    <div className="import-files">
      <label htmlFor={id}>{t(field.label)}</label>
      <label
        className="import-drop"
        data-dragging={dragging}
        onDragOver={(event) => {
          event.preventDefault();
          if (!disabled) setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(event) => {
          event.preventDefault();
          if (!disabled) choose([...event.dataTransfer.files]);
        }}
      >
        <input
          className="visually-hidden"
          id={id}
          type="file"
          aria-label={t(field.label)}
          aria-describedby={`${id}-hint`}
          accept={field.accept}
          multiple={multiple}
          onChange={(event) => {
            choose([...(event.currentTarget.files ?? [])]);
            event.currentTarget.value = "";
          }}
        />
        <Icon name="arrowUp" size={22} />
        <span>
          {t(multiple ? "importDropFiles" : "importDropFile")} <b>{t("importBrowse")}</b>
        </span>
      </label>
      <FailureNote text={error} />
      {files.length > 0 && (
        <ul className="import-selected" aria-live="polite">
          {files.map((file) => (
            <li key={`${file.name}-${file.size}-${file.lastModified}`}>
              <Icon name="clip" size={16} />
              <span>{file.name}</span>
              <DeleteButton
                label={t("removeFile", { name: file.name })}
                onClick={() => {
                  setError(null);
                  onChange(files.filter((other) => other !== file));
                }}
              />
            </li>
          ))}
        </ul>
      )}
      <small id={`${id}-hint`} className="hint">
        {t(field.hint)}
      </small>
    </div>
  );
}
