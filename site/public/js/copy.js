const RESET_MS = 2000;

/** The text of a code block. The prompts are drawn by CSS, so they are not part of it. */
const commandsIn = (block) => block.textContent.trim();

/** Selects the code, so a visitor can copy it by hand when the clipboard is refused. */
function select(block) {
  const range = document.createRange();
  range.selectNodeContents(block);
  const selection = getSelection();
  selection.removeAllRanges();
  selection.addRange(range);
}

/** Copy buttons: each copies the code block named by data-copy, and says so for data-copy-ms, or 2 seconds.
 *  A button is `is-done` after a copy, and `is-selected` when the clipboard refused and the code is selected. */
export function startCopyButtons() {
  const status = document.querySelector("[data-copy-status]");
  for (const button of document.querySelectorAll("[data-copy]")) {
    const block = document.getElementById(button.dataset.copy);
    const label = button.querySelector("[data-copy-label]");
    const idle = label.textContent;
    let timer = 0;
    button.addEventListener("click", async () => {
      let copied = true;
      try {
        await navigator.clipboard.writeText(commandsIn(block));
      } catch {
        copied = false;
        block.hidden = false;
        select(block);
      }
      label.textContent = copied ? "Copied" : "Selected";
      button.classList.toggle("is-done", copied);
      button.classList.toggle("is-selected", !copied);
      if (status) status.textContent = copied ? "Copied to the clipboard" : "Selected. Press Ctrl+C or Cmd+C to copy";
      clearTimeout(timer);
      timer = setTimeout(() => {
        label.textContent = idle;
        button.classList.remove("is-done", "is-selected");
      }, Number(button.dataset.copyMs) || RESET_MS);
    });
  }
}
