/** @jsxImportSource react */
import { useId, useState } from "react";
import { DURATION_UNITS } from "./campaign-summary.ts";
import { Select } from "./popup.tsx";
import { oneOrMany, t } from "./text.ts";

type Unit = keyof typeof DURATION_UNITS;

/** Only the campaign definition uses the suffix. Keep the chosen unit while the amount is empty. */
export function DurationField({
  label,
  hint,
  required,
  inline,
  disabled,
  value,
  onChange,
}: {
  label: string;
  hint?: string;
  required?: boolean;
  inline?: boolean;
  disabled?: boolean;
  value: string | undefined;
  onChange(value: string | undefined): void;
}) {
  const id = useId();
  const hintId = useId();
  const [emptyUnit, setEmptyUnit] = useState<Unit>("d");
  const suffix = value?.at(-1);
  const unit = suffix === "m" || suffix === "h" || suffix === "d" ? suffix : emptyUnit;
  const amount = value?.slice(0, -1) ?? "";
  const invalid = amount !== "" && !/^[1-9]\d{0,3}$/.test(amount);
  return (
    <div className="duration-field">
      <label className={inline ? "visually-hidden" : "field"} htmlFor={id}>
        <span>{label}</span>
      </label>
      <div className="duration-control">
        <input
          id={id}
          aria-describedby={invalid || hint ? hintId : undefined}
          aria-invalid={invalid || undefined}
          pattern="[1-9][0-9]{0,3}"
          inputMode="numeric"
          placeholder={inline ? "7" : undefined}
          required={required}
          disabled={disabled}
          value={amount}
          onChange={(event) => {
            const number = event.target.value;
            if (number === "") {
              setEmptyUnit(unit);
              onChange(undefined);
            } else if (/^\d+$/.test(number)) {
              onChange(number.replace(/^0+(?=\d)/, "") + unit);
            }
          }}
        />
        <Select<Unit>
          label={t("durationUnit", { field: label })}
          side="end"
          disabled={disabled ?? false}
          value={unit}
          choices={(["m", "h", "d"] as const).map((suffix) => {
            const [one, many] = DURATION_UNITS[suffix];
            return {
              value: suffix,
              label: t(oneOrMany(Number(amount), one, many), { count: "" }).trim(),
            };
          })}
          onChange={(next) => {
            setEmptyUnit(next);
            if (amount) onChange(amount + next);
          }}
        />
      </div>
      {(invalid || hint) && (
        <small className="hint" id={hintId}>
          {invalid ? t("durationRange") : hint}
        </small>
      )}
    </div>
  );
}
