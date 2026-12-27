import {
  aht,
  ahtVerdict,
  axisFor,
  BENCHMARKS,
  csat,
  csatVerdict,
  downtimeFor,
  durationParts,
  formatDuration,
  linkHtml,
  logShare,
  mailtoLink,
  mailtoVerdict,
  nps,
  npsVerdict,
  PERIOD_SECONDS,
  queryNumber,
  slaLadder,
  slaVerdict,
  staffing,
  uptimeFor,
  uptimeVerdict,
  whatsappLink,
  whatsappNumber,
  whatsappVerdict,
} from "./tool-math.js";

const FACE_COUNT = 20;
const MAX_FLEET = 48;
const PERIODS = ["day", "week", "month", "year"];
const PERIOD_NAMES = { day: "Per day", week: "Per week", month: "Per month", year: "Per year" };
const LOG_TICKS = [
  [1, "1 s"],
  [60, "1 min"],
  [3600, "1 h"],
  [86_400, "1 day"],
  [31_557_600, "1 year"],
];

const numberText = (value, digits = 1) =>
  Number(value.toFixed(digits)).toLocaleString("en-US", { maximumFractionDigits: digits });
const percentText = (value, digits = 1) => `${numberText(value, digits)}%`;
const signedText = (value) => {
  const rounded = Number(value.toFixed(1));
  return rounded > 0 ? `+${rounded}` : String(rounded);
};
const plural = (count, one, many) => `${numberText(count, 0)} ${count === 1 ? one : many}`;

const ICONS = {
  boat: '<svg viewBox="0 0 32 32"><path class="sail" d="M15 3v18H5z"/><path class="sail" d="M17 8v13h8z"/><path class="hull" d="M2 23h28l-4.5 6h-19z"/></svg>',
  face: '<svg viewBox="0 0 24 24"><circle class="head" cx="12" cy="12" r="10.5"/><circle class="eye" cx="8.6" cy="10" r="1.5"/><circle class="eye" cx="15.4" cy="10" r="1.5"/><path class="smile" d="M7.6 14.2q4.4 4.4 8.8 0"/><path class="flat" d="M8.4 15.4h7.2"/></svg>',
  check: '<svg viewBox="0 0 20 20"><path d="M5 10.5l3.2 3L15 6.5"/></svg>',
  cross: '<svg viewBox="0 0 20 20"><path d="M6 6l8 8M14 6l-8 8"/></svg>',
};

/** Fills an empty visual with its skeleton once, so later updates can animate. */
function skeleton(visual, html) {
  if (!visual.firstElementChild) visual.innerHTML = html;
  return (selector) => visual.querySelector(selector);
}

export function setPercent(element, name, share) {
  element.style.setProperty(name, `${Math.max(0, Math.min(100, share))}%`);
}

/** Places each [data-at] mark along a track, as a percent of the track. */
function placeMarks(visual, toShare) {
  for (const mark of visual.querySelectorAll("[data-at]")) setPercent(mark, "--at", toShare(Number(mark.dataset.at)));
}

const scaleLabel = (at, text, side) => `<span data-at="${at}" class="${side}">${text}</span>`;

function drawNps(visual, result) {
  const find = skeleton(
    visual,
    `<div class="viz-split" aria-hidden="true"><i class="is-good"></i><i class="is-fair"></i><i class="is-poor"></i></div>
    <div class="viz-scale" aria-hidden="true">
      <div class="viz-ends"><span>-100</span><span>+100</span></div>
      <div class="viz-track"><i class="viz-fill"></i><i class="viz-tick" data-at="0"></i><i class="viz-tick is-soft" data-at="${BENCHMARKS.npsSaas}"></i><i class="viz-tick is-soft" data-at="${BENCHMARKS.npsEcommerce}"></i><span class="viz-pin">${ICONS.boat}</span></div>
      <div class="viz-labels">${scaleLabel(0, "0", "")}${scaleLabel(BENCHMARKS.npsSaas, "41<small>B2B SaaS</small>", "is-before")}${scaleLabel(BENCHMARKS.npsEcommerce, "61<small>Ecommerce</small>", "is-after")}</div>
    </div>`,
  );
  const toShare = (score) => (score + 100) / 2;
  placeMarks(visual, toShare);
  const [good, fair, poor] = find(".viz-split").children;
  setPercent(poor, "--share", result.detractors);
  setPercent(fair, "--share", result.passives);
  setPercent(good, "--share", result.promoters);
  const at = toShare(result.score);
  setPercent(find(".viz-pin"), "--at", at);
  const fill = find(".viz-fill");
  setPercent(fill, "--from", Math.min(50, at));
  setPercent(fill, "--size", Math.abs(at - 50));
  fill.dataset.tone = result.score < 0 ? "poor" : "good";
}

function meter(label, at) {
  const side = at > 50 ? "is-before" : "is-after";
  return `<div class="viz-labels is-above">${scaleLabel(at, label, side)}</div><div class="viz-track"><i class="viz-fill"></i><i class="viz-tick" data-at="${at}"></i></div>`;
}

function drawCsat(visual, percent) {
  const find = skeleton(
    visual,
    `<div class="viz-faces" aria-hidden="true">${`<span class="viz-face">${ICONS.face}</span>`.repeat(FACE_COUNT)}</div>
    <p class="viz-caption" data-caption></p>
    <div class="viz-meter" aria-hidden="true">${meter("Live chat average 79.9%", BENCHMARKS.csatChat)}</div>`,
  );
  placeMarks(visual, (value) => value);
  const happy = Math.round((percent / 100) * FACE_COUNT);
  for (const [index, face] of [...find(".viz-faces").children].entries()) {
    face.classList.toggle("is-happy", index < happy);
  }
  find("[data-caption]").textContent = `About ${happy} in ${FACE_COUNT} people were satisfied.`;
  const fill = find(".viz-fill");
  setPercent(fill, "--size", percent);
  fill.dataset.tone = percent >= BENCHMARKS.csatChat ? "good" : "fair";
}

function drawAht(visual, chatEach, wrapEach) {
  const total = chatEach + wrapEach;
  const axis = axisFor(Math.max(total, BENCHMARKS.chatMinutesHigh) * 1.1);
  const ticks = Array.from({ length: axis.end / axis.step + 1 }, (_, index) => index * axis.step);
  const toShare = (minutes) => (minutes / axis.end) * 100;
  if (visual.dataset.end === String(axis.end)) return updateAht(visual, toShare, chatEach, wrapEach);
  visual.dataset.end = String(axis.end);
  visual.innerHTML = `<div class="viz-band-row" aria-hidden="true"><span class="viz-band"><span>Benchmark chat length</span></span></div>
    <div class="viz-stack" aria-hidden="true"><i class="is-chat"></i><i class="is-wrap"></i></div>
    <div class="viz-labels" aria-hidden="true">${ticks.map((tick) => scaleLabel(tick, tick === 0 ? "0" : `${tick} min`, tick === axis.end ? "is-before" : tick === 0 ? "is-after" : "")).join("")}</div>`;
  placeMarks(visual, toShare);
  const band = visual.querySelector(".viz-band");
  setPercent(band, "--from", toShare(BENCHMARKS.chatMinutesLow));
  setPercent(band, "--size", toShare(BENCHMARKS.chatMinutesHigh - BENCHMARKS.chatMinutesLow));
  updateAht(visual, toShare, chatEach, wrapEach);
}

function updateAht(visual, toShare, chatEach, wrapEach) {
  const [chat, wrap] = visual.querySelector(".viz-stack").children;
  setPercent(chat, "--size", toShare(chatEach));
  setPercent(wrap, "--size", toShare(wrapEach));
}

function syncFleet(fleet, onChat, cover) {
  const shown = Math.min(onChat + cover, MAX_FLEET);
  while (fleet.children.length > shown) fleet.lastElementChild.remove();
  while (fleet.children.length < shown) {
    const boat = document.createElement("span");
    boat.innerHTML = ICONS.boat;
    fleet.append(boat);
  }
  for (const [index, boat] of [...fleet.children].entries()) boat.classList.toggle("is-cover", index >= onChat);
}

function drawStaffing(visual, result, input) {
  const find = skeleton(
    visual,
    `<div class="viz-fleet" aria-hidden="true"></div>
    <div class="viz-legend"><span class="is-on" data-on></span><span class="is-cover" data-cover></span><span data-more></span></div>
    <p class="viz-caption is-lead" data-service></p>
    <div class="viz-meter" aria-hidden="true"></div>`,
  );
  find("[data-service]").textContent = `${percentText(result.serviceLevel)} of chats picked up within ${formatDuration(input.targetSeconds)}`;
  const cover = result.scheduled - result.agents;
  syncFleet(find(".viz-fleet"), result.agents, cover);
  find("[data-on]").textContent = `${numberText(result.agents, 0)} on chat`;
  find("[data-cover]").textContent = `${numberText(cover, 0)} to cover shrinkage`;
  const hidden = result.scheduled - MAX_FLEET;
  find("[data-more]").textContent = hidden > 0 ? `${numberText(hidden, 0)} more not drawn` : "";
  const meterBox = find(".viz-meter");
  if (meterBox.dataset.target !== String(input.targetPercent)) {
    meterBox.dataset.target = String(input.targetPercent);
    meterBox.innerHTML = meter(`Target ${percentText(input.targetPercent)}`, input.targetPercent);
    placeMarks(meterBox, (value) => value);
  }
  const fill = meterBox.querySelector(".viz-fill");
  setPercent(fill, "--size", result.serviceLevel);
  fill.dataset.tone = "good";
}

function drawUptime(visual, down) {
  const find = skeleton(
    visual,
    `<dl class="viz-ruler">${PERIODS.map(
      (period) =>
        `<div class="viz-row${period === "month" ? " is-hero" : ""}"><dt>${PERIOD_NAMES[period]}</dt><dd><b data-period="${period}"></b><span class="viz-track" aria-hidden="true">${LOG_TICKS.map(([seconds]) => `<i class="viz-grid" data-at="${seconds}"></i>`).join("")}<i class="viz-fill"></i></span></dd></div>`,
    ).join("")}</dl>
    <div class="viz-labels" aria-hidden="true">${LOG_TICKS.map(([seconds, label], index) => scaleLabel(seconds, label, index === LOG_TICKS.length - 1 ? "is-before" : "")).join("")}</div>
    <p class="viz-caption">The bars use a log scale, so short outages still show.</p>`,
  );
  placeMarks(visual, (seconds) => logShare(seconds) * 100);
  for (const period of PERIODS) {
    const value = find(`[data-period="${period}"]`);
    value.textContent = formatDuration(down[period]);
    setPercent(value.nextElementSibling.querySelector(".viz-fill"), "--size", logShare(down[period]) * 100);
  }
}

function drawLadder(visual, ladder) {
  visual.innerHTML = `<div class="viz-ladder">${ladder
    .map(
      (rung) =>
        `<p class="viz-rung${rung.isMet ? " is-met" : ""}"><span class="viz-rung-icon" aria-hidden="true">${rung.isMet ? ICONS.check : ICONS.cross}</span><b>${rung.level}%</b><span>${rung.isMet ? `${formatDuration(rung.marginSeconds)} to spare` : `Missed by ${formatDuration(rung.marginSeconds)}`}</span></p>`,
    )
    .join("")}</div>`;
}

/**
 * Each tool reads its inputs by name and returns what to show, or null when they make no sense:
 * text for each [data-out], a verdict, and a summary to copy or the texts its [data-copies] buttons
 * copy. A calculator also draws its visual.
 */
export const TOOLS = {
  nps: (input) => {
    const result = nps(input.promoters, input.passives, input.detractors);
    if (!result) return null;
    const score = signedText(result.score);
    return {
      out: {
        score,
        promoters: percentText(result.promoters),
        passives: percentText(result.passives),
        detractors: percentText(result.detractors),
        total: numberText(result.total, 0),
        swing: `${numberText(200 / result.total)} points`,
      },
      verdict: npsVerdict(result.score),
      summary: `NPS ${score} from ${plural(result.total, "response", "responses")}: ${percentText(result.promoters)} promoters, ${percentText(result.passives)} passives and ${percentText(result.detractors)} detractors.`,
      draw: (visual) => drawNps(visual, result),
    };
  },
  csat: (input) => {
    const result = csat(input.satisfied, input.total);
    if (result === null) return null;
    return {
      out: {
        score: percentText(result),
        satisfied: numberText(input.satisfied, 0),
        total: numberText(input.total, 0),
        unhappy: numberText(input.total - input.satisfied, 0),
        swing: `${numberText(100 / input.total, 2)} points`,
      },
      verdict: csatVerdict(result),
      summary: `CSAT ${percentText(result)}: ${numberText(input.satisfied, 0)} of ${plural(input.total, "rating", "ratings")} were satisfied.`,
      draw: (visual) => drawCsat(visual, result),
    };
  },
  aht: (input) => {
    const minutes = aht(input.chat, input.wrapUp, input.conversations);
    if (minutes === null) return null;
    const chatEach = input.chat / input.conversations;
    const wrapEach = input.wrapUp / input.conversations;
    return {
      out: {
        aht: durationParts(minutes * 60),
        ahtText: formatDuration(minutes * 60),
        chat: numberText(input.chat),
        wrapUp: numberText(input.wrapUp),
        conversations: numberText(input.conversations, 0),
        chatEach: formatDuration(chatEach * 60),
        wrapEach: formatDuration(wrapEach * 60),
        perHour: minutes > 0 ? numberText(60 / minutes) : "",
      },
      verdict: ahtVerdict(chatEach),
      summary: `Average handle time ${formatDuration(minutes * 60)}, over ${plural(input.conversations, "conversation", "conversations")}.`,
      draw: (visual) => drawAht(visual, chatEach, wrapEach),
      links: minutes > 0 ? { handleMinutes: queryNumber(String(minutes)) } : null,
    };
  },
  uptime: (input) => {
    const down = downtimeFor(input.uptime);
    const downShare = percentText(100 - input.uptime, 6);
    const text = (period) => formatDuration(down[period]);
    return {
      out: {
        month: durationParts(down.month),
        monthText: text("month"),
        downShare: input.uptime < 100 && downShare === "0%" ? "under 0.000001%" : downShare,
      },
      verdict: uptimeVerdict(input.uptime),
      summary: `${input.uptime}% uptime allows ${text("day")} of downtime a day, ${text("week")} a week, ${text("month")} a month and ${text("year")} a year.`,
      draw: (visual) => drawUptime(visual, down),
    };
  },
  downtime: (input) => {
    const seconds = input.hours * 3600 + input.minutes * 60 + input.seconds;
    const result = uptimeFor(seconds, input.period);
    if (result === null) return null;
    const uptime = percentText(result, 4);
    const shown = seconds > 0 && uptime === "100%" ? "99.9999%+" : uptime;
    return {
      out: {
        uptime: shown,
        period: input.period,
        periodSeconds: numberText(PERIOD_SECONDS[input.period], 0),
        downSeconds: numberText(seconds),
      },
      verdict: slaVerdict(seconds, input.period),
      summary: `${formatDuration(seconds)} of downtime in a ${input.period} is ${shown} uptime.`,
      draw: (visual) => drawLadder(visual, slaLadder(seconds, input.period)),
    };
  },
  staffing: (input) => {
    const result = staffing(input);
    if (!result) return null;
    return {
      out: {
        agents: numberText(result.agents, 0),
        scheduled: numberText(result.scheduled, 0),
        wait: formatDuration(result.averageWaitSeconds),
        occupancy: percentText(result.occupancy, 0),
        traffic: numberText(result.traffic, 2),
      },
      verdict: {
        tone: "info",
        text: `Schedule ${plural(result.scheduled, "person", "people")} so ${numberText(result.agents, 0)} ${result.agents === 1 ? "is" : "are"} on chat after breaks and time off.`,
      },
      summary: `${input.perHour} chats an hour at ${input.handleMinutes} min each, ${input.concurrency} at once: ${plural(result.agents, "person", "people")} on chat and ${numberText(result.scheduled, 0)} on the schedule. ${percentText(result.serviceLevel)} of chats picked up within ${formatDuration(input.targetSeconds)}.`,
      draw: (visual) => drawStaffing(visual, result, input),
    };
  },
  mailto: (input) => {
    const result = mailtoLink(input);
    if (!result) return null;
    const html = linkHtml(result.link, "Email us");
    return {
      out: { link: result.link, html, length: numberText(result.link.length, 0), recipients: numberText(result.recipients, 0) },
      verdict: mailtoVerdict(result.link, result.recipients),
      copies: { link: result.link, html },
    };
  },
  whatsapp: (input) => {
    const phone = whatsappNumber(input.country, input.phone);
    const link = phone && whatsappLink(phone.number, input.message);
    if (!link) return null;
    const html = linkHtml(link, "Chat on WhatsApp");
    return {
      out: { link, html, digits: numberText(phone.number.length, 0), length: numberText(input.message.length, 0) },
      verdict: whatsappVerdict(phone),
      copies: { link, html },
    };
  },
};
