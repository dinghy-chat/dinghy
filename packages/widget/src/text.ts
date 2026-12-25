// Every string the visitor reads has a key. English is here, in the chat bundle, and each other
// language is a file beside it, from texts/, which the chat loads with the saved look.
import type { Locale } from "./shared.ts";

// Apart from the others, so the loader does not bundle every string.
export const LAUNCHER_LABEL = "Open chat";
/** The chat's title, which the label launcher shows too. */
export const DEFAULT_TITLE = "Chat with us";

const en = {
  title: DEFAULT_TITLE,
  launcher: LAUNCHER_LABEL,
  teamOnline: "Online",
  teamAwayChat: "Away, we reply here",
  teamAway: "Away, we reply here and by email",
  replyMinutes: "Usually replies in {n} min",
  replyHours: "Usually replies in {n} h",
  waiting: "We will reply here",
  backAt: "We're back {day} at {time}",
  backToday: "We're back today at {time}",
  newReply: "New reply",
  older: "Load older messages",
  close: "Close chat",
  blocked: "You cannot send messages in this chat.",
  notHere: "This chat is not available on this site.",
  playGull: "Play with the gull",
  empty: "Send us a message. We will reply here.",
  inputLabel: "Your message",
  inputPlaceholder: "Write a message...",
  send: "Send",
  sending: "Sending...",
  failed: "Not sent. Select to try again.",
  reconnecting: "Reconnecting...",
  attachImage: "Attach an image",
  attachFile: "Attach an image or a file",
  fileRetry: "Not sent. Press Send to retry.",
  removeFile: "Remove {name}",
  emoji: "Add an emoji",
  imageAlt: "An image in this conversation",
  imageTooLarge: "This image is over 5 MB.",
  imageWrongType: "Send a PNG, JPEG or WebP image.",
  imageFailed: "That image could not be sent. Send a PNG, JPEG or WebP under 16 megapixels.",
  imageView: "View the image at full size",
  imageRemoved: "Image removed after 12 months",
  noRoom: "This chat cannot take more files right now.",
  fileTooLarge: "This file is over 10 MB.",
  fileWrongType:
    "Send an image, or a PDF, TXT, CSV, LOG, JSON, ZIP, DOC, DOCX, XLS, XLSX, PPT, PPTX, ODT, ODS, MP4 or MOV file.",
  fileRemoved: "File removed after 12 months",
  emailTitle: "Get replies by email",
  emailAfterFirst: "We'll email you when we reply, if you have left the page.",
  emailBeforeFirst: "Leave your email so we can reply",
  emailContact: "Leave your email so we can reach you.",
  emailLabel: "Your email",
  emailPlaceholder: "name@example.com",
  emailSave: "Save",
  emailSavedTo: "We'll email replies to {email}",
  emailSaved: "Email saved: {email}",
  emailInvalid: "Enter a valid email.",
  emailFailed: "Not saved. Try again.",
  brand: "Live chat by Dinghy",
  closed: "This conversation is closed. Write to us again any time.",
  reopened: "Conversation reopened",
  reply: "Reply",
  cancelReply: "Cancel the reply",
  you: "You",
  quoteDeleted: "Original message deleted",
  quoteImage: "Image",
  botTyping: "{name} is typing...",
  outboundCard: "A message from the team",
  outboundClose: "Close this message",
  help: "Help articles",
  helpSearch: "Search articles",
  helpNone: "No articles found.",
  helpFailed: "We couldn't load the help articles. Try again.",
  back: "Back",
  rateAsk: "How was this conversation?",
  rateGood: "Good",
  rateBad: "Bad",
  rated: "Thanks for your rating.",
};

export type Texts = typeof en;
export type TextId = keyof Texts;

let locale: Locale = "en";
let texts: Partial<Texts> = {};

/** Puts the chat in a language, with its texts. A key the texts lack stays in English. */
export function setLanguage(next: Locale, nextTexts: Partial<Texts>): void {
  locale = next;
  texts = nextTexts;
}

/** The chat's language, for dates and times and for the server. */
export const language = (): Locale => locale;

export function t(id: TextId): string {
  return texts[id] ?? en[id];
}
