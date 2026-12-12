import { LOCALES } from "../../../packages/widget/src/shared.ts";
import { COUNTRY_POINTS } from "./countries.ts";
import { browserTimeZone } from "./format.ts";
import { countryName, languageName } from "./place.ts";

export type ChoiceField = "country" | "timeZone" | "language";
export interface ChoiceOption {
  value: string;
  label: string;
}

export function hasChoices(field: string): field is ChoiceField {
  return field === "timeZone" || field === "country" || field === "language";
}

const byName = (a: ChoiceOption, b: ChoiceOption) => a.label.localeCompare(b.label);
const lists = new Map<ChoiceField, ChoiceOption[]>();
export function options(field: ChoiceField) {
  const saved = lists.get(field);
  if (saved) return saved;
  let choices: ChoiceOption[];
  if (field === "timeZone") {
    const zones = new Set([
      "UTC",
      browserTimeZone(),
      ...(Intl.supportedValuesOf?.("timeZone") ?? []),
    ]);
    choices = Array.from(zones, (value) => ({ value, label: value.replaceAll("_", " ") }));
  } else if (field === "country") {
    // ISO country codes also include territories with no point on the visitor map.
    const extra = "AQ BQ BV CC CX GF GI GP MQ RE SJ TK UM YT".split(" ");
    const countries = new Set([...Object.keys(COUNTRY_POINTS), ...extra]);
    choices = Array.from(countries, (value) => ({ value, label: countryName(value) })).sort(byName);
  } else {
    choices = LOCALES.map((value) => ({ value, label: languageName(value) })).sort(byName);
  }
  lists.set(field, choices);
  return choices;
}

export function choiceLabel(field: ChoiceField, value: string) {
  return options(field).find((option) => option.value === value)?.label ?? value;
}
