import { reducedMotion } from "./motion.js";

const HEADER_OFFSET = 84;

/** Same-page links scroll smoothly, leave the address alone, and move keyboard focus. */
function followSamePageLinks() {
  document.addEventListener("click", (event) => {
    // A modified click opens a new tab or window, as the browser normally does.
    if (event.metaKey || event.ctrlKey || event.shiftKey) return;
    const link = event.target.closest?.("a[href]");
    if (!link || link.origin !== location.origin || link.pathname !== location.pathname) return;
    const target = link.hash ? document.getElementById(decodeURIComponent(link.hash.slice(1))) : document.body;
    if (!target) return;
    link.closest(".contents")?.removeAttribute("open");
    event.preventDefault();
    const top = link.hash ? target.getBoundingClientRect().top + scrollY - HEADER_OFFSET : 0;
    scrollTo({ top, behavior: reducedMotion ? "auto" : "smooth" });
    target.setAttribute("tabindex", "-1");
    target.focus({ preventScroll: true });
  });
}

/** The header is yellow over the hero and white over the rest of the page. */
function flipHeaderPastHero(header) {
  const hero = document.querySelector("[data-hero]");
  const observer = new IntersectionObserver(
    ([entry]) => header.classList.toggle("is-past-hero", !entry.isIntersecting),
    { rootMargin: "-90px 0px 0px" },
  );
  observer.observe(hero);
}

const header = document.querySelector(".site-header");
followSamePageLinks();
flipHeaderPastHero(header);

const menu = header.querySelector("#main-nav");
if (menu) {
  menu.addEventListener("click", (event) => {
    if (event.target.closest("a")) menu.hidePopover?.();
  });
  matchMedia("(max-width: 760px)").addEventListener("change", () => menu.hidePopover?.());
}

// On small screens the floating launcher can cover the end of a line of text.
function putChatInHeader() {
  const chat = window.Dinghy;
  if (!chat?.open) return;
  const phone = matchMedia("(max-width: 640px)");
  const button = document.createElement("button");
  button.type = "button";
  button.className = "header-chat";
  button.textContent = "Chat";
  button.addEventListener("click", () => chat.open());
  chat.on("unread", (count) => {
    button.classList.toggle("has-unread", count > 0);
    button.setAttribute("aria-label", count ? `Chat, ${count} unread` : "Chat with Dinghy");
  });
  const sync = () => {
    if (phone.matches) {
      header.querySelector(".header-end").prepend(button);
      chat.hide();
    } else if (button.isConnected) {
      button.remove();
      chat.show();
    }
  };
  phone.addEventListener("change", sync);
  sync();
}

if (document.querySelector("article.doc")) {
  if (window.Dinghy?.open) putChatInHeader();
  else document.querySelector("script[data-key]")?.addEventListener("load", putChatInHeader, { once: true });
}
