/** @jsxImportSource react */
import { type PointerEvent, useState } from "react";
import { DEFAULT_COLORS } from "../../../packages/widget/src/shared.ts";
import { type Shade, shadeHex, shadeOf } from "./hex-color.ts";
import { t } from "./text.ts";

const SWATCHES = [
  DEFAULT_COLORS.primary,
  "#1f6bff",
  "#7548d9",
  "#c73682",
  DEFAULT_COLORS.accent,
  "#e67b13",
  "#12885b",
  "#087e91",
];

const fraction = (value: number) => Math.min(1, Math.max(0, value));

export function ColorPicker({
  value,
  onChange,
  finish,
}: {
  value: string;
  onChange(hex: string): void;
  finish(): void;
}) {
  // Keep the hue even at white or black, where the hex code cannot tell us what it was.
  const [shade, setShade] = useState(() => shadeOf(value));
  const { hue, saturation, brightness } = shade;
  const change = (next: Shade) => {
    setShade(next);
    onChange(shadeHex(next));
  };
  const pick = (event: PointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    change({
      hue,
      saturation: fraction((event.clientX - rect.left) / rect.width),
      brightness: fraction(1 - (event.clientY - rect.top) / rect.height),
    });
  };
  return (
    <div className="color-picker">
      <div
        className="color-plane"
        style={{ backgroundColor: `hsl(${hue} 100% 50%)` }}
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          event.preventDefault();
          event.currentTarget.setPointerCapture(event.pointerId);
          pick(event);
        }}
        onPointerMove={(event) => {
          if (event.currentTarget.hasPointerCapture(event.pointerId)) pick(event);
        }}
      >
        <span
          className="color-point"
          style={{
            left: `${100 * saturation}%`,
            top: `${100 * (1 - brightness)}%`,
            backgroundColor: value,
          }}
        />
        {(["saturation", "brightness"] as const).map((axis) => {
          const label = t(axis === "saturation" ? "colorSaturation" : "colorBrightness");
          const percent = Math.round(shade[axis] * 100);
          return (
            <label key={axis}>
              <input
                className="visually-hidden"
                type="range"
                aria-label={label}
                value={percent}
                onChange={(event) => change({ ...shade, [axis]: event.target.valueAsNumber / 100 })}
              />
              <span>
                {label} {percent}%
              </span>
            </label>
          );
        })}
      </div>
      <input
        type="range"
        className="color-hue"
        data-initial-focus
        aria-label={t("colorHue")}
        max={360}
        step="any"
        value={hue}
        onChange={(event) => change({ ...shade, hue: event.target.valueAsNumber })}
      />
      <div className="color-swatches">
        {SWATCHES.map((hex) => (
          <button
            type="button"
            key={hex}
            style={{ backgroundColor: hex }}
            aria-label={hex}
            aria-pressed={hex === value}
            onClick={() => change(shadeOf(hex))}
          />
        ))}
      </div>
      <div className="color-result">
        <label title={t("colorSystem")} style={{ backgroundColor: value }}>
          <input
            type="color"
            aria-label={t("colorSystem")}
            value={value}
            onChange={(event) => change(shadeOf(event.target.value))}
          />
        </label>
        <output>{value}</output>
        <button type="button" className="pill small dark" onClick={finish}>
          {t("done")}
        </button>
      </div>
    </div>
  );
}
