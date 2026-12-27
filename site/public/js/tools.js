import { parseQuery, queryNumber } from "./tool-math.js";
import { setPercent, TOOLS } from "./tool-results.js";

const URL_WRITE_DELAY_MS = 300;
const COPIED_LABEL_MS = 1800;
const FIELDS = "input[name], textarea[name]";
const SHARE_FIELDS = 'input[type="number"][name], input[type="radio"][name]';

const ICONS = {
  minus: '<svg viewBox="0 0 20 20"><path d="M4 10h12"/></svg>',
  plus: '<svg viewBox="0 0 20 20"><path d="M4 10h12M10 4v12"/></svg>',
  copy: '<svg viewBox="0 0 20 20"><rect x="7" y="7" width="10" height="10" rx="2.5"/><path d="M13 4.5V4a1.5 1.5 0 0 0-1.5-1.5h-7A1.5 1.5 0 0 0 3 4v7a1.5 1.5 0 0 0 1.5 1.5H5"/></svg>',
  link: '<svg viewBox="0 0 20 20"><path d="M8.5 11.5a3.5 3.5 0 0 0 5 0l3-3a3.5 3.5 0 0 0-5-5l-1 1"/><path d="M11.5 8.5a3.5 3.5 0 0 0-5 0l-3 3a3.5 3.5 0 0 0 5 5l1-1"/></svg>',
};

const results = new WeakMap();
const copyTimers = new WeakMap();

/** The inputs by name, or null when a field is empty or breaks its min, max or step. */
function readInputs(pane) {
  const input = {};
  let isValid = true;
  for (const field of pane.querySelectorAll(FIELDS)) {
    if (field.type === "radio") {
      if (field.checked) input[field.name] = field.value;
      continue;
    }
    if (field.type !== "number") {
      input[field.name] = field.value;
      continue;
    }
    const isFieldValid = field.value !== "" && field.validity.valid;
    if (isFieldValid) field.removeAttribute("aria-invalid");
    else field.setAttribute("aria-invalid", "true");
    isValid &&= isFieldValid;
    input[field.name] = field.valueAsNumber;
  }
  if (input.satisfied > input.total) {
    pane.querySelector('[name="satisfied"]').setAttribute("aria-invalid", "true");
    return null;
  }
  return isValid ? input : null;
}

/** Shows a number, or a duration as big values with small units. */
function showValue(target, value) {
  if (!Array.isArray(value)) {
    target.textContent = value;
    return value.length;
  }
  target.replaceChildren(
    ...value.flatMap(([amount, unit]) => {
      const small = document.createElement("small");
      small.textContent = unit;
      return [amount, small];
    }),
  );
  return value.reduce((chars, [amount, unit]) => chars + amount.length + unit.length * 0.45 + 0.4, 0);
}

function update(pane) {
  const input = readInputs(pane);
  const result = input && TOOLS[pane.dataset.tool](input);
  pane.querySelector("[data-error]").hidden = Boolean(result);
  pane.classList.toggle("is-invalid", !result);
  syncControls(pane);
  const verdict = pane.querySelector("[data-verdict]");
  const visual = pane.querySelector("[data-visual]");
  pane.querySelector("[data-status]").textContent = "";
  for (const button of pane.querySelectorAll("[data-share], [data-copies]")) {
    button.disabled = !result;
    if (button.dataset.label) button.querySelector("span").textContent = button.dataset.label;
  }
  for (const link of pane.querySelectorAll("a[data-link], a[data-href]")) {
    if (!result || (link.dataset.link && !result.links)) {
      link.removeAttribute("href");
      link.setAttribute("aria-disabled", "true");
      continue;
    }
    link.removeAttribute("aria-disabled");
    link.href = link.dataset.link
      ? `${link.dataset.link}?${new URLSearchParams(result.links)}`
      : result.copies[link.dataset.href];
  }
  if (!result) {
    results.delete(pane);
    for (const target of pane.querySelectorAll("[data-out]")) target.textContent = "";
    verdict.textContent = "";
    if (visual) {
      visual.replaceChildren();
      delete visual.dataset.end;
    }
    return;
  }
  results.set(pane, result);
  for (const target of pane.querySelectorAll("[data-out]")) {
    const chars = showValue(target, result.out[target.dataset.out] ?? "");
    if (target.classList.contains("tool-big")) target.style.setProperty("--chars", String(Math.max(3, chars)));
  }
  verdict.textContent = result.verdict.text;
  verdict.dataset.tone = result.verdict.tone;
  result.draw?.(visual);
}

/** Keeps each slider and preset chip in step with its number field. */
function syncControls(pane) {
  for (const range of pane.querySelectorAll("[data-for]")) {
    const field = pane.querySelector(`[name="${range.dataset.for}"]`);
    if (field.value !== "" && document.activeElement !== range) range.value = field.value;
    setPercent(range, "--fill", ((range.valueAsNumber - range.min) / (range.max - range.min)) * 100);
  }
  for (const chip of pane.querySelectorAll("[data-preset]")) {
    const field = pane.querySelector(`[name="${chip.dataset.preset}"]`);
    chip.setAttribute("aria-pressed", String(field.valueAsNumber === Number(chip.value)));
  }
}

function setField(field, value) {
  field.value = value;
  field.dispatchEvent(new Event("input", { bubbles: true }));
}

function addSteppers(card) {
  for (const box of card.querySelectorAll(".tool-input[data-stepper]")) {
    const field = box.querySelector("input");
    const name = box.closest(".tool-field").querySelector(".tool-label b").textContent.toLowerCase();
    const button = (delta, icon, label) => {
      const step = document.createElement("button");
      step.type = "button";
      step.className = "tool-step";
      step.tabIndex = -1;
      step.setAttribute("aria-label", `${label} ${name}`);
      step.innerHTML = icon;
      step.addEventListener("click", () => {
        const next = (Number.isNaN(field.valueAsNumber) ? 0 : field.valueAsNumber) + delta;
        setField(field, String(Math.max(Number(field.min || 0), Math.round(next))));
      });
      return step;
    };
    box.prepend(button(-1, ICONS.minus, "Less"));
    box.append(button(1, ICONS.plus, "More"));
  }
}

function fieldSpec(card) {
  const spec = {};
  for (const field of card.querySelectorAll(SHARE_FIELDS)) {
    if (field.type === "radio") spec[field.name] = [...(spec[field.name] ?? []), field.value];
    else spec[field.name] = "number";
  }
  return spec;
}

function applyQuery(card) {
  const values = parseQuery(location.search, fieldSpec(card));
  for (const field of card.querySelectorAll(SHARE_FIELDS)) {
    const value = values[field.name];
    if (value === undefined) continue;
    if (field.type === "radio") field.checked = field.value === value;
    else field.value = value;
  }
}

// Old generator links can still contain addresses and messages. Never load these into the form.
function removeGeneratorQuery(card) {
  const url = new URL(location.href);
  for (const field of card.querySelectorAll(FIELDS)) url.searchParams.delete(field.name);
  if (url.href !== location.href) history.replaceState(history.state, "", url);
}

function writeQuery(card) {
  const params = new URLSearchParams();
  for (const field of card.querySelectorAll(SHARE_FIELDS)) {
    if (field.closest("[hidden]") || (field.type === "radio" && !field.checked)) continue;
    params.set(field.name, field.type === "number" ? queryNumber(field.value) : field.value);
  }
  history.replaceState(history.state, "", `${location.pathname}?${params}${location.hash}`);
}

function showMode(card) {
  const mode = card.querySelector('input[name="mode"]:checked')?.value;
  if (!mode) return;
  for (const pane of card.querySelectorAll("[data-tool]")) pane.hidden = pane.dataset.tool !== mode;
}

/** Sends a PostHog event, when analytics.js has set PostHog up and no blocker stopped it. */
function track(event, pane) {
  window.posthog?.capture?.(event, { tool: pane.dataset.tool, page_path: location.pathname });
}

async function copy(card, button) {
  const pane = button.closest("[data-tool]");
  const result = results.get(pane);
  if (!result) return;
  let text;
  if (button.dataset.share) {
    writeQuery(card);
    text = button.dataset.share === "link" ? location.href : `${result.summary}\n${location.href}`;
  } else {
    text = result.copies[button.dataset.copies];
  }
  const label = button.querySelector("span");
  button.dataset.label ??= label.textContent;
  try {
    await navigator.clipboard.writeText(text);
    if (results.get(pane) !== result) return;
    label.textContent = "Copied";
    track(button.dataset.share === "link" ? "tool link copied" : "tool result copied", pane);
  } catch {
    if (results.get(pane) !== result) return;
    label.textContent = "Copy failed";
  }
  pane.querySelector("[data-status]").textContent = label.textContent;
  clearTimeout(copyTimers.get(button));
  copyTimers.set(button, setTimeout(() => {
    label.textContent = button.dataset.label;
  }, COPIED_LABEL_MS));
}

function decorateButtons(card) {
  for (const button of card.querySelectorAll("[data-share], [data-copies]")) {
    const label = document.createElement("span");
    label.textContent = button.textContent;
    button.innerHTML = button.dataset.share === "link" ? ICONS.link : ICONS.copy;
    button.append(label);
  }
}

let isUsed = false;

function setUp(card) {
  const canShare = Boolean(card.querySelector("[data-share]"));
  if (canShare) applyQuery(card);
  else removeGeneratorQuery(card);
  showMode(card);
  addSteppers(card);
  decorateButtons(card);
  let writeTimer = 0;
  card.addEventListener("input", (event) => {
    const field = event.target;
    const pane = field.closest("[data-tool]");
    if (field.dataset.for) setField(pane.querySelector(`[name="${field.dataset.for}"]`), field.value);
    else if (pane) update(pane);
    else showMode(card);
    if (!isUsed) {
      isUsed = true;
      track("tool used", pane ?? card.querySelector("[data-tool]:not([hidden])"));
    }
    if (canShare) {
      clearTimeout(writeTimer);
      const active = card.querySelector("[data-tool]:not([hidden])");
      if (results.has(active)) writeTimer = setTimeout(() => writeQuery(card), URL_WRITE_DELAY_MS);
      else history.replaceState(history.state, "", location.pathname + location.hash);
    }
  });
  card.addEventListener("click", (event) => {
    const button = event.target.closest("button[data-share], button[data-copies], button[data-preset]");
    if (!button) return;
    if (button.dataset.preset === undefined) copy(card, button);
    else setField(button.closest("[data-tool]").querySelector(`[name="${button.dataset.preset}"]`), button.value);
  });
  for (const pane of card.querySelectorAll("[data-tool]")) update(pane);
}

for (const card of document.querySelectorAll(".tool")) setUp(card);
