// "Still need help?" opens the chat. It shows only where scripts run.
for (const band of document.querySelectorAll(".contact")) {
  band.hidden = false;
  band.querySelector("button").addEventListener("click", () => {
    if (window.Dinghy?.open) window.Dinghy.open();
    else {
      window.Dinghy ??= {};
      window.Dinghy.q ??= [];
      window.Dinghy.q.push(["open"]);
    }
  });
}

// "/" goes to the search, and the search of the Guide template says so.
const search = document.querySelector(".search input");
if (search) {
  if (document.documentElement.classList.contains("guide")) {
    const key = document.createElement("kbd");
    key.textContent = "/";
    search.after(key);
  }
  document.addEventListener("keydown", (event) => {
    const isTyping = event.target.closest?.("input, textarea, select, [contenteditable]");
    if (event.key !== "/" || event.ctrlKey || event.metaKey || event.altKey || isTyping) return;
    event.preventDefault();
    search.focus();
  });
}

// "On this page" marks the part that the reader is at.
const parts = [...document.querySelectorAll(".toc a")].map((link) => ({
  link,
  heading: document.getElementById(decodeURIComponent(link.hash.slice(1))),
}));
if (parts.length > 0) {
  const TOP_PX = 120;
  const mark = () => {
    const read = parts.filter((one) => one.heading?.getBoundingClientRect().top < TOP_PX);
    const here = read.at(-1) ?? parts[0];
    for (const { link } of parts) link.classList.toggle("is-here", link === here.link);
  };
  let isAsked = false;
  addEventListener(
    "scroll",
    () => {
      if (isAsked) return;
      isAsked = true;
      requestAnimationFrame(() => {
        isAsked = false;
        mark();
      });
    },
    { passive: true },
  );
  mark();
}
