// The emoji picker's choices, shared by the widget and the operator app. Each is one code point
// with an emoji look by default, so spreading the string splits it and no font draws it as text.
export const EMOJIS = [..."😀😂😊😍🙂😉😎🤔😅😢😮😴🙏👍👎👋👏🙌💪💙🎉🔥✨✅❌👀💡🚀📦⏳☕🎁"];

/** Phosphor Icons (MIT) Smiley, regular weight: the picker's button. */
export const SMILEY_ICON =
  "M128 24a104 104 0 100 208 104 104 0 000-208zm0 192a88 88 0 110-176 88 88 0 010 176zm-48-108a12 12 0 1124 0 12 12 0 01-24 0zm72 0a12 12 0 1124 0 12 12 0 01-24 0zm23 48c-10 18-27 28-47 28s-37-10-47-28a8 8 0 1114-8c7 13 19 20 33 20s26-7 33-20a8 8 0 0114 8z";

/**
 * Puts an emoji where the caret is, or over the selected text, and returns the new value. The
 * caret goes after the emoji once the caller has rendered that value.
 */
export function insertEmoji(field: HTMLTextAreaElement | HTMLInputElement, emoji: string): string {
  const { value, maxLength } = field;
  const start = field.selectionStart ?? value.length;
  const end = field.selectionEnd ?? value.length;
  const next = value.slice(0, start) + emoji + value.slice(end);
  // A full field stays as it is, as it does when someone types.
  if (maxLength > 0 && next.length > maxLength) return value;
  const caret = start + emoji.length;
  requestAnimationFrame(() => {
    field.focus();
    field.setSelectionRange(caret, caret);
  });
  return next;
}
