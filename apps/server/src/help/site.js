// Opens the chat from "Still need help?". The button shows only where scripts run.
const stuck = document.querySelector(".stuck");
if (stuck) {
  stuck.hidden = false;
  stuck.querySelector("button").addEventListener("click", () => {
    if (window.Dinghy?.open) window.Dinghy.open();
    else {
      window.Dinghy ??= {};
      window.Dinghy.q ??= [];
      window.Dinghy.q.push(["open"]);
    }
  });
}
