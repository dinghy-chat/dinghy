/** Splits a box's text into a typed part and a hidden rest, so the box keeps its size while it types. */
export function typeInto(box) {
  const text = box.textContent;
  const typed = document.createElement("bdi");
  const caret = document.createElement("i");
  const rest = document.createElement("bdi");
  caret.className = "caret";
  rest.className = "rest";
  box.replaceChildren(typed, caret, rest);
  const show = (count) => {
    typed.textContent = text.slice(0, count);
    rest.textContent = text.slice(count);
  };
  show(0);
  return { show, length: text.length };
}
