/** @jsxImportSource react */
import { useState } from "react";
import type { Condition, WorkspaceApi } from "./api.ts";
import {
  addValues,
  conditionOf,
  FIELD_CHOICES,
  type FieldChoice,
  type GroupDraft,
  type GroupMatch,
  groupOf,
  isGroup,
  kindOf,
  listValues,
  newGroup,
  newRule,
  type Op,
  opsFor,
  type RuleDraft,
  takesKey,
  takesList,
  takesValue,
  withOperator,
} from "./campaign-conditions.ts";
import { replaceAt } from "./campaign-draft.ts";
import { FIELD_TEXT, opText } from "./campaign-summary.ts";
import { ChoiceSearch } from "./choice-search.tsx";
import { choiceLabel, hasChoices } from "./choice-values.ts";
import { DurationField } from "./duration-field.tsx";
import { Icon } from "./icons.tsx";
import { useLoad } from "./load.ts";
import { Select } from "./popup.tsx";
import { ScheduleField } from "./schedule-field.tsx";
import { type TextId, t } from "./text.ts";
import { DeleteButton } from "./ui.tsx";

const MATCHES: { value: GroupMatch; label: TextId }[] = [
  { value: "all", label: "conditionMatchAll" },
  { value: "any", label: "conditionMatchAny" },
  { value: "none", label: "conditionMatchNone" },
];

/** The words of the button that adds a rule, by how the group joins its rules. */
const ADD_TEXT: Record<GroupMatch, TextId> = {
  all: "conditionAndRule",
  any: "conditionOrRule",
  none: "conditionAddRule",
};

/** Adding a token never reparses the other tokens. */
function ValueTokens({ rule, onChange }: { rule: RuleDraft; onChange(rule: RuleDraft): void }) {
  const { field } = rule;
  const fixed = hasChoices(field);
  const [typed, setTyped] = useState("");
  const values = listValues(rule);
  const add = () => {
    if (typed.trim() !== "") onChange({ ...rule, value: addValues(rule, typed) });
    setTyped("");
  };
  return (
    <>
      {values.map((value) => (
        <span key={JSON.stringify(value)} className="value-token">
          {fixed ? choiceLabel(field, String(value)) : String(value)}
          <button
            type="button"
            className="token-remove"
            aria-label={t("conditionRemoveValue", {
              value: fixed ? choiceLabel(field, String(value)) : String(value),
            })}
            onClick={() => onChange({ ...rule, value: values.filter((one) => one !== value) })}
          >
            <Icon name="close" size={12} />
          </button>
        </span>
      ))}
      {fixed ? (
        <ChoiceSearch
          field={field}
          label={t(FIELD_TEXT[field])}
          value=""
          exclude={values.map(String)}
          onChange={(next) => onChange({ ...rule, value: [...values, next] })}
        />
      ) : (
        <input
          className="value-add"
          aria-label={t("conditionValue")}
          placeholder={t("conditionAddValue")}
          value={typed}
          // A list with no value matches nobody, so the form asks for one.
          required={values.length === 0}
          onChange={(event) => setTyped(event.target.value)}
          onBlur={add}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key !== "Enter" && event.key !== ",") return;
            event.preventDefault();
            add();
          }}
        />
      )}
    </>
  );
}

const EXAMPLES = { country: "FR", language: "en", timeZone: "Europe/" };

/** The box for a rule's value, by its field's kind and its operator. */
function ValueInput({
  rule,
  onChange: change,
}: {
  rule: RuleDraft;
  onChange(rule: RuleDraft): void;
}) {
  const onChange = (text: string) => change({ ...rule, text, value: undefined });
  const kind = kindOf(rule.field);
  const label = t("conditionValue");
  if (takesList(rule.op)) return <ValueTokens rule={rule} onChange={change} />;
  const { field, op } = rule;
  if (hasChoices(field) && op !== "contains") {
    return (
      <ChoiceSearch
        field={field}
        label={t(FIELD_TEXT[field])}
        value={rule.text}
        onChange={onChange}
      />
    );
  }
  if (kind === "boolean") {
    return (
      <Select
        label={label}
        value={rule.text === "false" ? "false" : "true"}
        choices={[
          { value: "true", label: t("conditionYes") },
          { value: "false", label: t("conditionNo") },
        ]}
        onChange={onChange}
      />
    );
  }
  if (rule.op === "older_than") {
    return (
      <DurationField
        label={label}
        inline
        required
        value={rule.text}
        onChange={(duration) => onChange(duration ?? "")}
      />
    );
  }
  if (kind === "time") {
    return (
      <ScheduleField
        label={label}
        inline
        type="datetime-local"
        value={rule.text}
        required
        onChange={onChange}
      />
    );
  }
  return (
    <input
      aria-label={label}
      type={
        kind === "number" ? "number" : field === "email" && op !== "contains" ? "email" : "text"
      }
      min={kind === "number" ? 0 : undefined}
      inputMode={kind === "number" ? "numeric" : field === "email" ? "email" : undefined}
      placeholder={op === "contains" && hasChoices(field) ? EXAMPLES[field] : undefined}
      value={rule.text}
      required
      onChange={(event) => onChange(event.target.value)}
    />
  );
}

/** The IDs of the lists of names that `NameLists` suggests as a rule's key is typed. */
const ATTRIBUTE_NAMES = "attribute-names";
export const EVENT_NAMES = "event-names";

/**
 * The attribute keys and event names of recent contacts, as lists a key field suggests from. A new
 * name can still be typed, for an attribute or an event no contact has yet.
 */
export function NameLists({ api }: { api: WorkspaceApi }) {
  const fields = useLoad(() => api.contactFields(), [api]).data;
  return (
    <>
      <datalist id={ATTRIBUTE_NAMES}>
        {fields?.attributes.map(({ name }) => (
          <option key={name} value={name} />
        ))}
      </datalist>
      <datalist id={EVENT_NAMES}>
        {fields?.events.map(({ name }) => (
          <option key={name} value={name} />
        ))}
      </datalist>
    </>
  );
}

function RuleRow({
  rule,
  fields,
  onChange,
  onRemove,
}: {
  rule: RuleDraft;
  fields: FieldChoice[];
  onChange(rule: RuleDraft): void;
  onRemove(): void;
}) {
  const keyLabel = t(rule.field === "attribute" ? "conditionAttributeKey" : "conditionEventName");
  return (
    <li className="condition-rule">
      <Select<FieldChoice>
        label={t("conditionField")}
        value={rule.field}
        choices={fields.map((field) => ({ value: field, label: t(FIELD_TEXT[field]) }))}
        onChange={(field) => onChange({ ...newRule(field), id: rule.id, key: rule.key })}
      />
      {takesKey(rule.field) && (
        <input
          list={rule.field === "attribute" ? ATTRIBUTE_NAMES : EVENT_NAMES}
          aria-label={keyLabel}
          placeholder={keyLabel}
          value={rule.key}
          autoCapitalize="none"
          spellCheck={false}
          required
          onChange={(event) => onChange({ ...rule, key: event.target.value })}
        />
      )}
      <Select<Op>
        label={t("conditionOp")}
        value={rule.op}
        choices={opsFor(rule).map((op) => ({ value: op, label: opText(rule.field, op) }))}
        onChange={(op) => {
          const next = withOperator(rule, op);
          onChange(
            rule.op === "contains" && hasChoices(rule.field)
              ? { ...next, text: "", value: undefined }
              : next,
          );
        }}
      />
      {takesValue(rule.op) && <ValueInput rule={rule} onChange={onChange} />}
      <button
        type="button"
        className="condition-remove quiet-danger"
        aria-label={t("conditionRemove")}
        onClick={onRemove}
      >
        <Icon name="trash" size={16} />
      </button>
    </li>
  );
}

function GroupBox({
  group,
  fields,
  quickRule,
  emptyText,
  onChange,
  onRemove,
}: {
  group: GroupDraft;
  fields: FieldChoice[];
  /** A field one click adds, with its yes, such as "Replied to this campaign". */
  quickRule: FieldChoice | null;
  emptyText: TextId;
  onChange(group: GroupDraft): void;
  /** Only a nested group can be removed. It holds no more groups. */
  onRemove?: () => void;
}) {
  const nested = onRemove !== undefined;
  const setItems = (items: GroupDraft["items"]) => onChange({ ...group, items });
  const replace = (index: number, next: RuleDraft | GroupDraft | null) =>
    setItems(replaceAt(group.items, index, next));
  const add = (item: RuleDraft | GroupDraft) => setItems([...group.items, item]);
  return (
    <div className={nested ? "condition-group nested" : "condition-group"}>
      <div className="condition-match">
        {group.items.length === 0 ? (
          <p className="hint">{t(emptyText)}</p>
        ) : (
          <Select<GroupMatch>
            label={t("conditionMatch")}
            value={group.match}
            choices={MATCHES.map((one) => ({ value: one.value, label: t(one.label) }))}
            onChange={(match) => onChange({ ...group, match })}
          />
        )}
        {nested && <DeleteButton label={t("conditionRemoveGroup")} onClick={onRemove} />}
      </div>
      <ul className="condition-items">
        {group.items.map((item, index) =>
          isGroup(item) ? (
            <li key={item.id}>
              <GroupBox
                group={item}
                fields={fields}
                quickRule={null}
                emptyText="conditionGroupEmpty"
                onChange={(next) => replace(index, next)}
                onRemove={() => replace(index, null)}
              />
            </li>
          ) : (
            <RuleRow
              key={item.id}
              rule={item}
              fields={fields}
              onChange={(next) => replace(index, next)}
              onRemove={() => replace(index, null)}
            />
          ),
        )}
      </ul>
      <div className="condition-adds">
        <button type="button" className="text-button" onClick={() => add(newRule())}>
          <Icon name="plus" size={14} />
          {t(group.items.length === 0 ? "conditionAddRule" : ADD_TEXT[group.match])}
        </button>
        {!nested && (
          <button type="button" className="text-button" onClick={() => add(newGroup([newRule()]))}>
            <Icon name="plus" size={14} />
            {t("conditionAddGroup")}
          </button>
        )}
        {quickRule !== null && (
          <button type="button" className="text-button" onClick={() => add(newRule(quickRule))}>
            <Icon name="plus" size={14} />
            {t("conditionAddQuick", { field: t(FIELD_TEXT[quickRule]) })}
          </button>
        )}
      </div>
    </div>
  );
}

/**
 * Rules on a contact, in groups that match all, any or none of their rules. It keeps what was typed
 * and gives the condition it makes on each change, or undefined with no rule. In a campaign's own
 * conditions, "Replied to this campaign" is one click away.
 */
export function ConditionBuilder({
  initial,
  inCampaign = false,
  emptyText,
  onChange,
}: {
  /** The condition it starts from. Later changes come from the builder alone. */
  initial: Condition | undefined;
  inCampaign?: boolean;
  emptyText: TextId;
  onChange(condition: Condition | undefined): void;
}) {
  const [root, setRoot] = useState(() => groupOf(initial));
  const fields = FIELD_CHOICES.filter((field) => inCampaign || field !== "repliedToCampaign");
  return (
    <GroupBox
      group={root}
      fields={fields}
      quickRule={inCampaign ? "repliedToCampaign" : null}
      emptyText={emptyText}
      onChange={(next) => {
        setRoot(next);
        onChange(conditionOf(next));
      }}
    />
  );
}
