/** @jsxImportSource react */
import {
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  useEffect,
  useRef,
  useState,
} from "react";
import type { LiveVisitor } from "./api.ts";
import { COUNTRY_POINTS } from "./countries.ts";
import { Icon } from "./icons.tsx";
import { countryName, flag } from "./place.ts";
import { plural, t } from "./text.ts";
import { pageName, visitorName } from "./visitor.ts";

const ZOOM_MIN = 1;
const ZOOM_MAX = 6;
const ZOOM_STEP = 1.5;
const WHEEL_STEP = 1.2;
const COUNTRY_ZOOM = 2.6;
/** The sea above the land, as a share of the map's height: `.live-world` starts 4% down. */
const WORLD_TOP = 0.04;

/** Zoom, and the land's offset as a share of the map's size, so a resize keeps the same view. */
type View = { scale: number; x: number; y: number };
const WHOLE_WORLD: View = { scale: ZOOM_MIN, x: 0, y: 0 };

/** A country under the pointer or focus, from a dot (which opens its card) or from a row. */
export type Lit = { country: string; from: "map" | "list" } | null;

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/** Keeps the land filling the map, so it never slides out of its box. */
function clampView(view: View): View {
  const min = 1 - view.scale;
  return { scale: view.scale, x: clamp(view.x, min, 0), y: clamp(view.y, min, 0) };
}

/** Zooms by a factor, keeping the point at (atX, atY), as shares of the map, in place. */
function zoomAround(view: View, factor: number, atX = 0.5, atY = 0.5): View {
  const scale = clamp(view.scale * factor, ZOOM_MIN, ZOOM_MAX);
  const ratio = scale / view.scale;
  return clampView({ scale, x: atX - (atX - view.x) * ratio, y: atY - (atY - view.y) * ratio });
}

/** Where a country's point sits on the unzoomed map, as shares of its width and height. */
function onMap([x, y]: [number, number]): [x: number, y: number] {
  return [x / 100, WORLD_TOP + (y / 100) * (1 - WORLD_TOP)];
}

function centerOn(point: [number, number]): View {
  const [x, y] = onMap(point);
  return clampView({ scale: COUNTRY_ZOOM, x: 0.5 - x * COUNTRY_ZOOM, y: 0.5 - y * COUNTRY_ZOOM });
}

/** "France: 2 people", for a dot and its card. */
function countryLine(country: string, count: number): string {
  const name = countryName(country);
  return plural(count, "visitorsInCountryOne", "visitorsInCountry", { country: name });
}

/** People by country, for the map's dots. */
function byCountry(visitors: LiveVisitor[]): Map<string, LiveVisitor[]> {
  const groups = new Map<string, LiveVisitor[]>();
  for (const one of visitors) {
    if (one.country === null) continue;
    const group = groups.get(one.country);
    if (group === undefined) groups.set(one.country, [one]);
    else group.push(one);
  }
  return groups;
}

/** Drag to pan, and wheel to zoom around the pointer. */
function usePanZoom(mapRef: RefObject<HTMLElement | null>) {
  const [view, setView] = useState(WHOLE_WORLD);
  const [isDragging, setDragging] = useState(false);
  const drag = useRef<{ pointerX: number; pointerY: number; start: View } | null>(null);
  const viewRef = useRef(view);
  viewRef.current = view;

  useEffect(() => {
    const map = mapRef.current;
    if (map === null) return;
    const onWheel = (event: WheelEvent) => {
      const zoomIn = event.deltaY < 0;
      // At the whole world, scrolling down moves the page instead of trapping it.
      if (!zoomIn && viewRef.current.scale === ZOOM_MIN) return;
      event.preventDefault();
      const box = map.getBoundingClientRect();
      const atX = (event.clientX - box.left) / box.width;
      const atY = (event.clientY - box.top) / box.height;
      setView((current) => zoomAround(current, zoomIn ? WHEEL_STEP : 1 / WHEEL_STEP, atX, atY));
    };
    map.addEventListener("wheel", onWheel, { passive: false });
    return () => map.removeEventListener("wheel", onWheel);
  }, [mapRef]);

  const onPointerDown = (event: ReactPointerEvent<HTMLElement>) => {
    if (event.target instanceof Element && event.target.closest("button") !== null) return;
    drag.current = { pointerX: event.clientX, pointerY: event.clientY, start: view };
    event.currentTarget.setPointerCapture(event.pointerId);
    setDragging(true);
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLElement>) => {
    const from = drag.current;
    if (from === null) return;
    const box = event.currentTarget.getBoundingClientRect();
    setView(
      clampView({
        scale: from.start.scale,
        x: from.start.x + (event.clientX - from.pointerX) / box.width,
        y: from.start.y + (event.clientY - from.pointerY) / box.height,
      }),
    );
  };
  const onPointerUp = () => {
    drag.current = null;
    setDragging(false);
  };
  return {
    view,
    setView,
    isDragging,
    handlers: { onPointerDown, onPointerMove, onPointerUp, onPointerCancel: onPointerUp },
  };
}

/** The card over a dot: who is in that country, and on which page. */
function MapCard({
  country,
  people,
  view,
}: {
  country: string;
  people: LiveVisitor[];
  view: View;
}) {
  const point = COUNTRY_POINTS[country];
  if (point === undefined) return null;
  const [x, y] = onMap(point);
  const top = view.y + y * view.scale;
  return (
    <div
      // In the upper half the card opens below the dot, so the map's edge does not cut it.
      className={top < 0.5 ? "live-card below" : "live-card"}
      aria-hidden="true"
      style={{
        left: `clamp(var(--card-edge), ${(view.x + x * view.scale) * 100}%, 100% - var(--card-edge))`,
        top: `${top * 100}%`,
      }}
    >
      <b>
        {flag(country)} {countryLine(country, people.length)}
      </b>
      <ul>
        {people.map((one) => (
          <li key={one.tab} className="live-card-row">
            <span>{one.visitor === null ? t("visitorAnonymous") : visitorName(one.visitor)}</span>
            <em>{pageName(one.title, one.page)}</em>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The world in dots: one per country, with its count when more than one person is there. */
export function WorldMap({
  visitors,
  country,
  lit,
  onLight,
  onCountry,
}: {
  visitors: LiveVisitor[];
  country: string | null;
  lit: Lit;
  onLight(lit: Lit): void;
  onCountry(country: string | null): void;
}) {
  const mapRef = useRef<HTMLElement>(null);
  const { view, setView, isDragging, handlers } = usePanZoom(mapRef);
  const groups = byCountry(visitors);
  const choose = (next: string | null) => {
    const point = next === null ? undefined : COUNTRY_POINTS[next];
    setView(point === undefined ? WHOLE_WORLD : centerOn(point));
    onCountry(next);
  };
  const cardCountry = lit?.from === "map" ? lit.country : null;
  const cardPeople = cardCountry === null ? undefined : groups.get(cardCountry);
  // Hover opens the card without moving keyboard focus to the map.
  useEffect(() => {
    if (cardCountry === null) return;
    const dismiss = (event: KeyboardEvent) => {
      if (event.key === "Escape") onLight(null);
    };
    document.addEventListener("keydown", dismiss);
    return () => document.removeEventListener("keydown", dismiss);
  }, [cardCountry, onLight]);
  return (
    <figure
      ref={mapRef}
      className={["live-map", isDragging && "dragging", view.scale > ZOOM_MIN && "zoomed"]
        .filter(Boolean)
        .join(" ")}
      aria-label={t("visitorsMap")}
      onKeyDown={(event) => {
        if (event.key === "Escape" && country !== null) choose(null);
      }}
      {...handlers}
    >
      <div
        className="live-zoom"
        style={{ transform: `translate(${view.x * 100}%, ${view.y * 100}%) scale(${view.scale})` }}
      >
        <div className="live-world">
          <div className="live-land" aria-hidden="true" />
          {[...groups].map(([place, people]) => {
            const point = COUNTRY_POINTS[place];
            if (point === undefined) return null;
            const className = [
              "live-dot",
              people.length > 1 && "group",
              lit?.country === place && "lit",
              country !== null && country !== place && "dim",
            ];
            return (
              <button
                key={place}
                type="button"
                className={className.filter(Boolean).join(" ")}
                // The inverse of the zoom keeps each dot the same size on screen.
                style={{
                  left: `${point[0]}%`,
                  top: `${point[1]}%`,
                  transform: `translate(-50%, -50%) scale(${1 / view.scale})`,
                }}
                // The map card already shows the country and the people there.
                title=""
                aria-label={countryLine(place, people.length)}
                aria-pressed={country === place}
                onClick={() => choose(place)}
                onPointerEnter={() => onLight({ country: place, from: "map" })}
                onPointerLeave={() => onLight(null)}
                onFocus={() => onLight({ country: place, from: "map" })}
                onBlur={() => onLight(null)}
              >
                {people.length > 1 && people.length}
              </button>
            );
          })}
        </div>
      </div>
      {cardCountry !== null && cardPeople !== undefined && (
        <MapCard country={cardCountry} people={cardPeople} view={view} />
      )}
      {country !== null && (
        <button type="button" className="live-reset" onClick={() => choose(null)}>
          {t("visitorsAllCountries")}
          <Icon name="close" size={14} />
        </button>
      )}
      <div className="live-tools">
        <button
          type="button"
          className="live-tool"
          aria-label={t("zoomIn")}
          onClick={() => setView((current) => zoomAround(current, ZOOM_STEP))}
        >
          <Icon name="plusBold" size={16} />
        </button>
        <button
          type="button"
          className="live-tool"
          aria-label={t("zoomOut")}
          onClick={() => setView((current) => zoomAround(current, 1 / ZOOM_STEP))}
        >
          <Icon name="minusBold" size={16} />
        </button>
      </div>
      <figcaption className="live-hint">{t("visitorsMapHint")}</figcaption>
    </figure>
  );
}
