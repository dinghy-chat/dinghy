/** @jsxImportSource react */
import { type ReactNode, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { loadTexts } from "../../../packages/widget/src/locale.ts";
import {
  clearPreview,
  type PreviewProps,
  renderPreview,
} from "../../../packages/widget/src/preview.tsx";
import type { Locale } from "../../../packages/widget/src/shared.ts";
import { setLanguage, type Texts, t as widgetText } from "../../../packages/widget/src/text.ts";
import { type TextId, t } from "./text.ts";

// The form uses the same translations as the preview, including its English fallbacks.
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useWidgetText(id: keyof Texts) {
  return useSyncExternalStore(subscribe, () => widgetText(id));
}

/**
 * The chat as visitors see it, in `locale`, drawn by the widget's own code in a Shadow DOM. It is a
 * picture: its sample buttons do nothing, so nothing can reach them.
 */
export function WidgetDrawing({
  locale,
  onPick,
  ...props
}: PreviewProps & { locale: Locale; onPick?(id: TextId): void }) {
  const host = useRef<HTMLDivElement>(null);
  const [texts, setTexts] = useState<{ locale: Locale; texts: Partial<Texts> } | null>(null);
  useEffect(() => {
    let current = true;
    void loadTexts("/widget/", locale).then((loaded) => {
      if (current) setTexts({ locale, texts: loaded });
    });
    return () => {
      current = false;
    };
  }, [locale]);
  useEffect(() => {
    if (texts?.locale !== locale) return;
    setLanguage(locale, texts.texts);
    for (const listener of listeners) listener();
  }, [locale, texts]);
  // On every render, so each change in the form shows at once.
  useEffect(() => {
    const element = host.current;
    if (element === null) return;
    const shadow = element.shadowRoot ?? element.attachShadow({ mode: "open" });
    renderPreview(shadow, props);
  });
  // With the page, so the sea's animation frames and listeners stop.
  useEffect(() => {
    const shadow = host.current?.shadowRoot;
    return () => {
      if (shadow) clearPreview(shadow);
    };
  }, []);
  // Keep the mock forms inert. Each section is also reachable in the form.
  if (!onPick) return <div ref={host} inert />;
  return (
    <div
      className="widget-picker"
      onPointerUp={(event) => {
        const shadow = host.current?.shadowRoot;
        if (!shadow) return;
        const hit = (selector: string) =>
          Array.from(shadow.querySelectorAll(selector)).some((element) => {
            const box = element.getBoundingClientRect();
            return (
              event.clientX >= box.left &&
              event.clientX <= box.right &&
              event.clientY >= box.top &&
              event.clientY <= box.bottom
            );
          });
        onPick(
          hit(".scene b, .empty")
            ? "widgetTextsTitle"
            : hit(".head")
              ? "widgetHeaderTitle"
              : hit(".compose, .card")
                ? "widgetFilesEmailTitle"
                : "widgetLayoutTitle",
        );
      }}
    >
      <div ref={host} inert />
    </div>
  );
}

export function PreviewFrame({
  controls,
  note,
  children,
}: {
  controls: ReactNode;
  note?: ReactNode;
  children: ReactNode;
}) {
  const [folded, setFolded] = useState(false);
  return (
    <section className="widget-preview" aria-label={t("previewTitle")} data-folded={folded}>
      <div className="preview-bar">
        <h3>{t("previewTitle")}</h3>
        <button
          type="button"
          className="text-button preview-fold"
          onClick={() => setFolded(!folded)}
        >
          {t(folded ? "previewShow" : "previewHide")}
        </button>
      </div>
      <div className="preview-body">
        {controls}
        <div className="preview-stage">{children}</div>
        {note}
      </div>
    </section>
  );
}
