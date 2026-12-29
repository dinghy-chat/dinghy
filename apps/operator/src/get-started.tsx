/** @jsxImportSource react */
import { useEffect, useRef, useState } from "react";
import type { GetStarted as Steps, WorkspaceApi } from "./api.ts";
import { Icon } from "./icons.tsx";
import type { Loaded } from "./load.ts";
import { useFadeOut } from "./motion.ts";
import type { SettingsPage } from "./settings.tsx";
import { type TextId, t } from "./text.ts";

type StepName = Exclude<keyof Steps, "dismissed">;

/**
 * Each step, its words and the page that does it. A test chat starts on the site, from Install. An
 * optional step shows in the list, but the count and the end of the steps leave it out.
 */
const STEPS: { name: StepName; text: TextId; page: SettingsPage; optional?: true }[] = [
  { name: "install", text: "stepInstall", page: "install" },
  { name: "logo", text: "stepLogo", page: "workspace", optional: true },
  { name: "widget", text: "stepWidget", page: "appearance", optional: true },
  { name: "notifications", text: "stepNotifications", page: "notifications", optional: true },
  { name: "chat", text: "stepChat", page: "install" },
  { name: "team", text: "stepTeam", page: "team", optional: true },
];
const REQUIRED = STEPS.filter((step) => step.optional !== true);

/**
 * The steps show nothing new once they are hidden or done and the empty Inbox's scene has its last
 * look, which reads the chat and install steps. The Inbox then stops reading them on each change.
 */
export function isStepsSettled(steps: Steps | null): boolean {
  if (steps === null || !steps.chat || !steps.install) return false;
  return steps.dismissed || REQUIRED.every((step) => steps[step.name]);
}

const RING_RADIUS = 8;
const RING_LENGTH = 2 * Math.PI * RING_RADIUS;

function ProgressRing({ done, total }: { done: number; total: number }) {
  return (
    <svg className="progress-ring" width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
      <circle className="ring-track" cx="10" cy="10" r={RING_RADIUS} />
      <circle
        className="ring-fill"
        cx="10"
        cy="10"
        r={RING_RADIUS}
        strokeDasharray={`${(RING_LENGTH * done) / total} ${RING_LENGTH}`}
        // At zero, a round cap would still draw a dot.
        opacity={done > 0 ? 1 : 0}
      />
    </svg>
  );
}

/**
 * "Get started 1/2" at the foot of the sidebar, for owners and admins. It opens the steps, which the
 * server checks, until all are done or the member hides them, on every device.
 */
export function GetStarted({
  api,
  steps,
  onOpen,
}: {
  api: WorkspaceApi;
  /** The steps, which the Inbox loads again on changes in the workspace. */
  steps: Loaded<Steps>;
  onOpen(page: SettingsPage): void;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const attachPanel = useFadeOut(useRef<HTMLElement>(null));
  // Read again each time the steps open, as a step may have been done in Settings meanwhile.
  // biome-ignore lint/correctness/useExhaustiveDependencies: opening asks for a load.
  useEffect(() => {
    if (open) steps.reload();
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const away = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const [channelsOff, setChannelsOff] = useState(false);
  useEffect(() => {
    if (!open) return;
    let current = true;
    void api.alerts().then(
      (alerts) => {
        if (current)
          setChannelsOff(!alerts.pushKey && !alerts.emailAvailable && !alerts.telegramAvailable);
      },
      () => {
        if (current) setChannelsOff(false);
      },
    );
    return () => {
      current = false;
    };
  }, [api, open]);
  const state = steps.data;
  if (state === null || state.dismissed) return null;
  const done = REQUIRED.filter((step) => state[step.name]).length;
  const next = REQUIRED.find((step) => !state[step.name]);
  if (next === undefined) return null;
  const total = REQUIRED.length;
  return (
    <div className="get-started" ref={root}>
      {open && (
        <section ref={attachPanel} className="get-started-panel" aria-label={t("getStarted")}>
          <header>
            <div>
              <h2>{t("getStarted")}</h2>
              <p className="steps-progress">{t("getStartedDone", { done, total })}</p>
            </div>
            <button
              type="button"
              className="icon-button"
              aria-label={t("getStartedClose")}
              onClick={() => setOpen(false)}
            >
              <Icon name="close" size={18} />
            </button>
          </header>
          <p className="hint">{t("getStartedHelp")}</p>
          {channelsOff && !state.notifications && <p className="hint">{t("setupChannelsOff")}</p>}
          <ol>
            {STEPS.map((step) => (
              <li key={step.name} className={state[step.name] ? "done" : undefined}>
                <button
                  type="button"
                  onClick={() => {
                    setOpen(false);
                    onOpen(step.page);
                  }}
                >
                  <span className="step-mark" aria-hidden="true">
                    <Icon name="check" size={14} />
                  </span>
                  <span className="step-text">{t(step.text)}</span>
                  {step.optional && <span className="chip">{t("stepOptional")}</span>}
                  {state[step.name] ? (
                    <span className="visually-hidden">{t("stepDone")}</span>
                  ) : (
                    <Icon name="chevronRight" size={14} />
                  )}
                </button>
              </li>
            ))}
          </ol>
          <button
            type="button"
            className="text-button quiet"
            onClick={() => {
              void api.dismissGetStarted().then(steps.reload, steps.reload);
              setOpen(false);
            }}
          >
            {t("getStartedDismiss")}
          </button>
        </section>
      )}
      <button
        type="button"
        className="get-started-button"
        aria-label={`${t("getStarted")} · ${t("getStartedProgress", { done, total })} · ${t("getStartedNext", { step: t(next.text) })}`}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <ProgressRing done={done} total={total} />
        <span className="get-started-words">
          <strong>{t("getStarted")}</strong>
          <small>{t("getStartedNext", { step: t(next.text) })}</small>
        </span>
        <span className="steps-count">{t("getStartedProgress", { done, total })}</span>
      </button>
    </div>
  );
}
