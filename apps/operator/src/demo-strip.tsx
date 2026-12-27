/** @jsxImportSource react */
import { t } from "./text.ts";
import { DOCS_URL } from "./ui.tsx";

/** Only the public demo's entry turns this on. */
export const demoMode = { isOn: false };

/** The line on top of the demo's panel, over the list, the chat and the contact. */
export function DemoStrip() {
  if (!demoMode.isOn) return null;
  return (
    <p className="demo-strip">
      <b>{t("demoTitle")}</b> <span>{t("demoPrivacy")}</span>
      <a href={`${DOCS_URL}self-hosting`} target="_top">
        {t("demoSelfHost")}
      </a>
    </p>
  );
}
