/** @jsxImportSource react */
import { useCallback, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { type ChoiceField, type ChoiceOption, choiceLabel, options } from "./choice-values.ts";
import { Icon } from "./icons.tsx";
import { useFadeOut } from "./motion.ts";
import { flag } from "./place.ts";
import { useFloating, whenMoved } from "./popup.tsx";
import { t } from "./text.ts";

const prompts = {
  country: "countryPlaceholder",
  timeZone: "zonePlaceholder",
  language: "languagePlaceholder",
} as const;

const normalize = (text: string) =>
  text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[_/]+/g, " ").trim();

/** Search the readable names, but keep the codes the server compares with each visitor. */
export function ChoiceSearch({
  field,
  label,
  value,
  exclude,
  onChange,
}: {
  field: ChoiceField;
  label: string;
  value: string;
  exclude?: string[];
  onChange(value: string): void;
}) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const attach = useFadeOut(list);
  const [query, setQuery] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  const open = query !== null;
  const close = useCallback(() => setQuery(null), []);
  const selected = choiceLabel(field, value);
  const matches = useMemo(() => {
    if (query === null) return [];
    const search = normalize(query);
    const known = options(field);
    // Keep an existing value even if this browser doesn't list it, such as a zone alias.
    const choices =
      value && !known.some((item) => item.value === value)
        ? [{ value, label: value }, ...known]
        : known;
    const filtered = choices.filter(
      (item) =>
        !exclude?.includes(item.value) &&
        (normalize(item.label).includes(search) || normalize(item.value).includes(search)),
    );
    // Exact codes like US must come before names such as Australia.
    const exact = filtered.findIndex((item) => normalize(item.value) === search);
    if (exact > 0) filtered.unshift(...filtered.splice(exact, 1));
    return filtered;
  }, [field, query, value, exclude]);
  const start = () => {
    if (open) return;
    setActive(
      Math.max(
        0,
        options(field).findIndex((item) => item.value === value),
      ),
    );
    setQuery("");
  };
  const pick = (choice: ChoiceOption) => {
    close();
    onChange(choice.value);
  };
  useFloating(open, input, list, "start", close);
  useLayoutEffect(() => {
    if (open) list.current?.children[active]?.scrollIntoView({ block: "nearest" });
  }, [active, open]);

  return (
    <div className="choice-search">
      <input
        ref={input}
        type="text"
        role="combobox"
        required={!value && !exclude?.length}
        autoComplete="off"
        spellCheck={false}
        aria-label={label}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-autocomplete="list"
        aria-activedescendant={open && matches[active] ? `${id}-${active}` : undefined}
        placeholder={selected || t(prompts[field])}
        value={query ?? selected}
        onClick={start}
        onFocus={(event) => event.target.select()}
        onBlur={close}
        onChange={(event) => {
          setQuery(event.target.value);
          setActive(0);
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Escape" && open) {
            event.preventDefault();
            event.stopPropagation();
            close();
          } else if (event.key === "Tab" && query && matches.length === 1 && matches[0]) {
            pick(matches[0]);
          } else if (event.key === "Enter" && open) {
            event.preventDefault();
            const item = matches[active];
            if (item) pick(item);
          } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            if (!open) start();
            else
              setActive(
                Math.max(
                  0,
                  Math.min(matches.length - 1, active + (event.key === "ArrowDown" ? 1 : -1)),
                ),
              );
          }
        }}
      />
      <Icon name="chevron" size={13} />
      {open && (
        <div
          ref={attach}
          id={id}
          role="listbox"
          aria-label={label}
          className="popup floating choice-options"
          onMouseDown={(event) => event.preventDefault()}
        >
          {matches.length === 0 && <p className="hint">{t("choiceNoResults")}</p>}
          {matches.map((item, index) => (
            // biome-ignore lint/a11y/useKeyWithClickEvents: The combobox keeps focus and handles its keys.
            <div
              key={item.value}
              id={`${id}-${index}`}
              role="option"
              tabIndex={-1}
              aria-selected={value === item.value}
              className={index === active ? "item active" : "item"}
              onPointerMove={(event) => whenMoved(event, () => setActive(index))}
              onClick={() => pick(item)}
            >
              {field === "country" && <span aria-hidden="true">{flag(item.value)}</span>}
              <div className="item-label">{item.label}</div>
              {field !== "timeZone" && <small className="select-note">{item.value}</small>}
              {value === item.value && <Icon name="check" size={16} />}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
