/** @jsxImportSource react */
import { type KeyboardEvent, useId, useLayoutEffect, useRef, useState } from "react";
import { DAY_NAMES } from "./campaign-summary.ts";
import { browserTimeZone } from "./format.ts";
import { Icon } from "./icons.tsx";
import { Popover } from "./popup.tsx";
import { t } from "./text.ts";

type FieldProps = {
  label: string;
  required?: boolean;
  inline?: boolean;
  hint?: string;
  value: string;
  onChange(value: string): void;
} & ({ type: "date"; timeZone: string; min?: string } | { type: "time" | "datetime-local" });

/** Keep the browser's localized, editable segments and use a dashboard popup for picking. */
export function ScheduleField(props: FieldProps) {
  const { label, type, value, onChange, required } = props;
  const id = useId();
  const min = props.type === "date" ? props.min : undefined;
  const tooEarly = Boolean(min && value && value < min);
  const hint = tooEarly ? t("scheduleEndTooEarly") : props.hint;
  return (
    <div className="schedule-field">
      <label className={props.inline ? "visually-hidden" : "field"} htmlFor={id}>
        <span>{label}</span>
      </label>
      <div className="schedule-control">
        <input
          id={id}
          type={type}
          min={min}
          max={type === "date" ? "9999-12-31" : undefined}
          required={required}
          aria-invalid={tooEarly || undefined}
          aria-describedby={hint ? `${id}-hint` : undefined}
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
        <Popover
          label={t("schedulePick", { field: label })}
          buttonClass="schedule-toggle"
          buttonContent={<Icon name={type === "time" ? "clock" : "calendar"} size={19} />}
        >
          {(finish) => {
            const choose = (next: string) => {
              onChange(next);
              finish();
            };
            if (props.type === "datetime-local") {
              return <DateTime value={value} optional={!required} choose={choose} />;
            }
            return props.type === "date" ? (
              <Calendar
                value={value}
                timeZone={props.timeZone}
                min={props.min}
                optional={!required}
                choose={choose}
              />
            ) : (
              <Clock value={value} choose={choose} />
            );
          }}
        </Popover>
      </div>
      {hint && (
        <small className="hint" id={`${id}-hint`}>
          {hint}
        </small>
      )}
    </div>
  );
}

type Picker = { value: string; choose(value: string): void };

// Calendar dates are civil days. UTC arithmetic avoids skipping a day at a clock change.
function offsetDay(day: Date, delta: number) {
  const next = new Date(day);
  next.setUTCDate(day.getUTCDate() + delta);
  return next;
}

function offsetMonth(day: Date, delta: number) {
  const next = new Date(day);
  next.setUTCMonth(day.getUTCMonth() + delta + 1, 0);
  next.setUTCDate(Math.min(day.getUTCDate(), next.getUTCDate()));
  return next;
}

const dayKey = (date: Date) => date.toISOString().slice(0, 10);
const monthLabel = new Intl.DateTimeFormat([], { month: "long", year: "numeric", timeZone: "UTC" });
const dateLabel = new Intl.DateTimeFormat([], { dateStyle: "full", timeZone: "UTC" });

/** Keep the date provisional until the operator confirms the time. */
function DateTime({ value, optional, choose }: Picker & { optional: boolean }) {
  const [date, time] = value.split("T");
  const [day, setDay] = useState(date ?? "");
  const [pickingTime, setPickingTime] = useState(false);
  const card = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const target = pickingTime ? "input:checked" : "[data-initial-focus]";
    card.current?.querySelector<HTMLElement>(target)?.focus({ preventScroll: true });
  }, [pickingTime]);
  return (
    <div className="schedule-combined" ref={card}>
      {pickingTime ? (
        <>
          <button type="button" className="schedule-back" onClick={() => setPickingTime(false)}>
            <Icon name="chevronRight" size={14} />
            <span className="visually-hidden">{t("scheduleChangeDate")}</span>
            {dateLabel.format(new Date(day))}
          </button>
          <Clock value={time ?? ""} choose={(next) => choose(`${day}T${next}`)} />
        </>
      ) : (
        <Calendar
          value={day}
          timeZone={browserTimeZone()}
          optional={optional}
          choose={(next) => {
            if (!next) return choose("");
            setDay(next);
            setPickingTime(true);
          }}
        />
      )}
    </div>
  );
}

function Calendar({
  value,
  timeZone,
  min = "",
  optional,
  choose,
}: Picker & { timeZone: string; min?: string | undefined; optional: boolean }) {
  const today = new Date().toLocaleDateString("en-CA", { timeZone });
  const [cursor, setCursor] = useState(() => {
    const initial = value.length === 10 ? value : today;
    return new Date(initial < min ? min : initial);
  });
  const grid = useRef<HTMLDivElement>(null);
  const moving = useRef(false);
  const first = offsetDay(cursor, 1 - cursor.getUTCDate());
  const monday = offsetDay(first, -((first.getUTCDay() + 6) % 7));
  const active = dayKey(cursor);
  const previous = offsetMonth(cursor, -1);
  const next = offsetMonth(cursor, 1);

  useLayoutEffect(() => {
    if (moving.current) {
      grid.current?.querySelector<HTMLButtonElement>(`[data-date="${active}"]`)?.focus();
      moving.current = false;
    }
  }, [active]);

  function move(event: KeyboardEvent) {
    const moves: Record<string, Date> = {
      ArrowLeft: offsetDay(cursor, -1),
      ArrowRight: offsetDay(cursor, 1),
      ArrowUp: offsetDay(cursor, -7),
      ArrowDown: offsetDay(cursor, 7),
      PageUp: previous,
      PageDown: next,
    };
    const target = moves[event.key];
    if (!target) return;
    event.preventDefault();
    if (target.getUTCFullYear() < 1 || target.getUTCFullYear() > 9999) return;
    const day = dayKey(target) < min ? new Date(min) : target;
    if (dayKey(day) === active) return;
    moving.current = true;
    setCursor(day);
  }

  return (
    <div className="schedule-calendar">
      <div className="schedule-heading">
        <strong aria-live="polite">{monthLabel.format(cursor)}</strong>
        <button
          type="button"
          aria-label={t("schedulePrevious")}
          disabled={previous.getUTCFullYear() < 1 || dayKey(previous).slice(0, 7) < min.slice(0, 7)}
          onClick={() => setCursor(dayKey(previous) < min ? new Date(min) : previous)}
        >
          <Icon name="chevronRight" size={16} />
        </button>
        <button
          type="button"
          aria-label={t("scheduleNext")}
          disabled={next.getUTCFullYear() > 9999}
          onClick={() => setCursor(next)}
        >
          <Icon name="chevronRight" size={16} />
        </button>
      </div>
      <div className="schedule-week" aria-hidden="true">
        {DAY_NAMES.map((day) => (
          <span key={day}>{day}</span>
        ))}
      </div>
      <div className="schedule-days" ref={grid}>
        {Array.from({ length: 42 }, (_, index) => {
          const day = offsetDay(monday, index);
          const key = dayKey(day);
          return (
            <button
              type="button"
              key={key}
              data-date={key}
              aria-label={dateLabel.format(day)}
              aria-current={key === today ? "date" : undefined}
              aria-pressed={key === value}
              disabled={key < min || day.getUTCFullYear() < 1 || day.getUTCFullYear() > 9999}
              className={day.getUTCMonth() !== cursor.getUTCMonth() ? "adjacent" : undefined}
              tabIndex={key === active ? 0 : -1}
              data-initial-focus={key === active ? "" : undefined}
              onKeyDown={move}
              onClick={() => choose(key)}
            >
              {day.getUTCDate()}
            </button>
          );
        })}
      </div>
      <div className="schedule-actions">
        {optional && (
          <button
            type="button"
            className="text-button"
            disabled={!value}
            onClick={() => choose("")}
          >
            {t("scheduleClear")}
          </button>
        )}
        <button
          type="button"
          className="pill small"
          disabled={today < min}
          onClick={() => choose(today)}
        >
          {t("today")}
        </button>
      </div>
    </div>
  );
}

function Clock({ value, choose }: Picker) {
  const [time, setTime] = useState(value || "09:00");
  const id = useId();
  const columns = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    for (const radio of columns.current?.querySelectorAll<HTMLInputElement>("input:checked") ??
      []) {
      const list = radio.closest("fieldset");
      if (list) list.scrollTop = radio.offsetTop - (list.clientHeight - radio.offsetHeight) / 2;
    }
  }, []);
  return (
    <div className="schedule-clock">
      <div className="schedule-columns" ref={columns}>
        {(["scheduleHours", "scheduleMinutes"] as const).map((part) => {
          const hours = part === "scheduleHours";
          const start = hours ? 0 : 3;
          return (
            <div key={part}>
              <div aria-hidden="true">{t(part)}</div>
              <fieldset aria-label={t(part)}>
                {Array.from({ length: hours ? 24 : 60 }, (_, index) => {
                  const digits = String(index).padStart(2, "0");
                  return (
                    <label key={digits}>
                      <input
                        type="radio"
                        name={id + part}
                        checked={time.slice(start, start + 2) === digits}
                        onChange={() =>
                          setTime(hours ? digits + time.slice(2) : time.slice(0, 3) + digits)
                        }
                        onKeyDown={(event) => {
                          if (event.key === "Enter") {
                            event.preventDefault();
                            choose(time);
                          }
                        }}
                      />
                      {digits}
                    </label>
                  );
                })}
              </fieldset>
            </div>
          );
        })}
      </div>
      <div className="schedule-heading">
        <strong>{time}</strong>
        <button type="button" className="pill small dark" onClick={() => choose(time)}>
          {t("done")}
        </button>
      </div>
    </div>
  );
}
