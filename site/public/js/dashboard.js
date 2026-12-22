import { reducedMotion, sleeperFor } from "./motion.js";
import { typeInto } from "./typing.js";

const ROUNDS = 2;
const VISIBLE_SHARE = 0.15;
const LETTER_MS = 24;
const EASE = "cubic-bezier(.2, .75, .3, 1)";
const HERE = "Has the chat open";
/** Megan's chat opens on an exchange from last week, so the inbox never starts empty. */
const MEGAN_EARLIER_LINES = 5;

/**
 * The inbox in the hero. Nora works through three chats: she answers and closes the first, uses a saved
 * reply in the second, and assigns, answers and snoozes the third. It then rests on the first chat.
 */
export function startDashboard() {
  if (reducedMotion) return;
  const app = document.querySelector(".app");
  const stage = app.firstElementChild;
  const pointer = app.querySelector(".app-pointer");
  // Smaller screens hide the list and the side panels, so the pointer has nothing to press there.
  const hasPointer = matchMedia("(min-width: 901px)");
  const wait = sleeperFor(app, VISIBLE_SHARE);

  const rows = {};
  const firstRows = {};
  for (const row of app.querySelectorAll("[data-row]")) {
    rows[row.dataset.row] = row;
    firstRows[row.dataset.row] = { html: row.innerHTML, className: row.className, hidden: row.hidden };
  }
  const chats = {};
  for (const chat of app.querySelectorAll("[data-conv]")) {
    chats[chat.dataset.conv] = {
      element: chat,
      lines: [...chat.querySelector(".app-log").children],
      box: chat.querySelector(".app-typed"),
      send: chat.querySelector(".send"),
      state: chat.querySelector("header .is-ok"),
      reply: [...chat.querySelectorAll(".msg-out")].at(-1).textContent,
    };
  }
  const waiting = app.querySelector(".app-waiting b");
  const badge = app.querySelector(".app-side nav em");
  const emptyBox = chats.megan.box.innerHTML;
  const ring = app.querySelector(".red-ring");

  const setWaiting = (count) => {
    waiting.textContent = badge.textContent = String(count);
  };

  /** Moves the pointer to an element and presses it. Skips one that this screen size hides. */
  async function press(element) {
    if (!hasPointer.matches || element.offsetParent === null) return wait(250);
    const from = stage.getBoundingClientRect();
    const to = element.getBoundingClientRect();
    const x = to.left - from.left + Math.min(to.width * 0.6, 90);
    const y = to.top - from.top + to.height * 0.55;
    pointer.style.opacity = "1";
    pointer.style.transform = `translate(${x}px, ${y}px)`;
    await wait(780);
    pointer.classList.add("is-pressing");
    element.classList.add("is-pressing", "is-hot");
    await wait(150);
    pointer.classList.remove("is-pressing");
    element.classList.remove("is-pressing");
  }

  /** Shows the next lines of a chat, and slides the ones above them up. */
  function reveal({ lines }, ...numbers) {
    const above = lines.filter((line) => !line.hidden);
    const before = above.map((line) => line.offsetTop);
    const added = numbers.map((number) => lines[number]);
    for (const line of added) line.hidden = false;
    above.forEach((line, i) => {
      line.animate(
        [{ transform: `translateY(${before[i] - line.offsetTop}px)` }, { transform: "none" }],
        { duration: 380, easing: EASE },
      );
    });
    for (const line of added)
      line.animate(
        [{ opacity: 0, transform: "translateY(14px) scale(.98)" }, { opacity: 1, transform: "none" }],
        { duration: 420, easing: EASE },
      );
  }

  async function write({ box }, text, letterMs = LETTER_MS) {
    box.textContent = text;
    const { show, length } = typeInto(box);
    for (let i = 1; i <= length; i++) {
      show(i);
      await wait(letterMs);
    }
  }

  /** Sets the preview under a name in the list. */
  function preview(id, text) {
    const line = rows[id].querySelector("p");
    line.textContent = text;
    line.classList.remove("is-typing");
  }

  function startTyping(id) {
    preview(id, "typing...");
    rows[id].querySelector("p").classList.add("is-typing");
    chats[id].state.textContent = "Typing...";
  }

  /** The visitor's message arrives, in the chat and in the list. */
  function receive(id, text, ...lines) {
    reveal(chats[id], ...lines);
    preview(id, text);
    chats[id].state.textContent = HERE;
  }

  /** Sends what is in the message box: it becomes the next lines of the chat. */
  async function sendReply(id, ...lines) {
    const chat = chats[id];
    await press(chat.send);
    chat.box.innerHTML = emptyBox;
    reveal(chat, ...lines);
    preview(id, `You: ${chat.reply}`);
    rows[id].querySelector(".is-waiting")?.remove();
  }

  function open(id) {
    const wasClosed = chats[id].element.hidden;
    for (const [key, { element }] of Object.entries(chats)) element.hidden = key !== id;
    for (const [key, row] of Object.entries(rows)) row.classList.toggle("is-on", key === id);
    rows[id].classList.remove("is-new");
    if (!wasClosed) return;
    const log = chats[id].element.querySelector(".app-log");
    log.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 260 });
  }

  /** Takes a row out of the list, or puts one in. */
  async function fold(row, away) {
    if (!away) row.hidden = false;
    const { height, paddingTop, paddingBottom } = getComputedStyle(row);
    // The list itself is hidden on a phone, so its rows have no height to animate.
    if (height !== "auto") {
      const full = { height, paddingTop, paddingBottom, opacity: 1 };
      const none = { height: "0px", paddingTop: 0, paddingBottom: 0, opacity: 0 };
      row.style.overflow = "hidden";
      await row.animate(away ? [full, none] : [none, full], { duration: 380, easing: EASE }).finished;
      row.style.overflow = "";
    }
    row.hidden = away;
  }

  function reset() {
    for (const [id, row] of Object.entries(rows)) {
      row.innerHTML = firstRows[id].html;
      row.className = firstRows[id].className;
      row.hidden = firstRows[id].hidden;
    }
    for (const chat of Object.values(chats)) {
      chat.box.innerHTML = emptyBox;
      chat.state.textContent = HERE;
    }
    const hideFrom = (id, first) => {
      for (const line of chats[id].lines.slice(first)) line.hidden = true;
    };
    hideFrom("megan", MEGAN_EARLIER_LINES);
    hideFrom("liam", 3);
    hideFrom("rosa", 4);
    for (const hot of app.querySelectorAll(".app-menu .is-hot")) hot.classList.remove("is-hot");
    const owner = chats.rosa.element.querySelector(".app-owner");
    owner.querySelector(".owner-none").hidden = false;
    owner.querySelector(".owner-nora").hidden = true;
    ring.classList.remove("is-drawn");
    pointer.style.opacity = "0";
    open("megan");
    setWaiting(3);
    startTyping("megan");
    rows.megan.querySelector(".is-waiting").hidden = true;
  }

  async function answerMegan() {
    const chat = chats.megan;
    const at = (line) => MEGAN_EARLIER_LINES + line;
    await wait(900);
    receive("megan", "Is my order stuck? It's a gift.", at(0));
    rows.megan.querySelector(".is-waiting").hidden = false;
    setWaiting(4);
    await wait(1100);
    receive("megan", "Sent an image", at(1), at(2));
    await wait(500);
    ring.classList.add("is-drawn");
    await wait(1600);
    reveal(chat, at(3));
    await wait(1200);
    await write(chat, chat.reply);
    await sendReply("megan", at(4), at(5));
    setWaiting(3);
    await wait(900);
    startTyping("megan");
    await wait(1300);
    receive("megan", "Thank you so much!", at(6));
    await wait(1300);
    await press(chat.element.querySelector(".close-chat"));
    await fold(rows.megan, true);
  }

  async function answerLiam() {
    const chat = chats.liam;
    const replies = chat.element.querySelector(".app-replies");
    await press(rows.liam);
    open("liam");
    await wait(900);
    await write(chat, "/pa", 170);
    replies.classList.add("is-on");
    await wait(500);
    void fold(rows.new, false);
    setWaiting(4);
    await wait(1000);
    await press(replies.querySelector(".is-hot"));
    replies.classList.remove("is-on");
    chat.box.textContent = chat.reply;
    await wait(900);
    await sendReply("liam", 3, 4);
    setWaiting(3);
    await wait(1200);
    startTyping("liam");
    await wait(1200);
    receive("liam", "Found it, it's paused. Thanks!", 5);
    await wait(1200);
    await press(chat.element.querySelector(".close-chat"));
    await fold(rows.liam, true);
  }

  async function answerRosa() {
    const chat = chats.rosa;
    const find = (selector) => chat.element.querySelector(selector);
    const people = find(".menu-assign");
    const more = find(".menu-more");
    const snooze = find(".menu-snooze");
    const meta = rows.rosa.querySelector(".row-meta");
    await press(rows.rosa);
    open("rosa");
    await wait(900);
    await press(find(".owner-none"));
    people.classList.add("is-on");
    await wait(350);
    await press(people.querySelector("span"));
    people.classList.remove("is-on");
    find(".owner-none").hidden = true;
    find(".owner-nora").hidden = false;
    meta.append(rows.jonas.querySelector(".row-meta .face").cloneNode());
    await wait(700);
    await write(chat, chat.reply);
    await sendReply("rosa", 4, 5);
    setWaiting(2);
    await wait(900);
    await press(find(".open-menu"));
    more.classList.add("is-on");
    await wait(300);
    await press(find(".open-snooze"));
    snooze.classList.add("is-on");
    await wait(300);
    await press(find(".until-tomorrow"));
    more.classList.remove("is-on");
    snooze.classList.remove("is-on");
    const chip = document.createElement("i");
    chip.className = "chip is-gray";
    chip.textContent = "Snoozed until 9:00 AM";
    meta.prepend(chip);
    meta.querySelector(".is-blue").remove();
    await wait(1700);
    await fold(rows.rosa, true);
    pointer.style.opacity = "0";
    await wait(1200);
  }

  async function run() {
    for (let round = 0; round < ROUNDS; round++) {
      reset();
      await answerMegan();
      await answerLiam();
      await answerRosa();
    }
    reset();
    for (const line of chats.megan.lines) line.hidden = false;
    ring.classList.add("is-drawn");
    preview("megan", "Thank you so much!");
    chats.megan.state.textContent = HERE;
  }

  void run();
}
