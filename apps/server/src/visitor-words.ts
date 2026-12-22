// The words of the emails a visitor gets, in each language the widget speaks. A visitor gets them
// in the widget's language from their last visit. Each language has every key, and English is the
// one for a visitor from before languages.

import type { Locale } from "../../../packages/widget/src/shared.ts";
import { CHAT_LINK_DAYS } from "./chat-link.ts";

/** A date and time in UTC, so a transcript reads the same anywhere. */
const utcTime = (locale: Locale) => {
  const format = new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "UTC",
  });
  return (at: Date) => `${format.format(at)} UTC`;
};

const en = {
  // What comes before a colon, as French puts a space there.
  lead: (text: string) => `${text}:`,
  hi: "Hi,",
  signOff: (team: string) => `Cheers,\nThe ${team} team`,
  you: "You",
  // A team reply whose author's account or key is gone.
  team: (name: string) => `The ${name} team`,
  quoteDeleted: "Original message deleted",
  quoteImage: "An image",
  anImage: "Sent an image.",
  aFile: (name: string | null) => (name === null ? "Sent a file." : `Sent the file ${name}.`),
  linkWarning: `The link works for ${CHAT_LINK_DAYS} days. Anyone who has it can read and reply, so don't forward this email.`,
  gotThisBecause: (name: string) =>
    `You got this email because someone used this address in a conversation with ${name}.`,
  stopHere: (stop: string) =>
    `If that wasn't you, or you'd rather not get these emails, stop them here: ${stop}`,
  stopThem: "Stop these emails",
  replySubject: (name: string) => `${name} replied to your message`,
  repliedTo: (name: string) => `${name} replied to your message:`,
  replied: (who: string) => `${who} replied`,
  answerHere: (chat: string) => `Read the conversation and answer here: ${chat}`,
  replyInChat: "Reply in the chat",
  transcriptSubject: (name: string) => `Your conversation with ${name}`,
  transcriptIntro: (name: string) => `Here is your conversation with ${name}, for your records.`,
  transcriptSince: (name: string) =>
    `Here is your conversation with ${name} since the last transcript we sent you, for your records.`,
  leftOut: (count: number) =>
    count === 1
      ? "1 earlier message is not in this email. Open the chat to read it."
      : `${count} earlier messages are not in this email. Open the chat to read them.`,
  transcriptImage: "Sent an image. Open the chat to see it.",
  transcriptFile: (name: string) => `Sent the file ${name}. Open the chat to download it.`,
  imageGone: "This image is no longer available.",
  fileGone: "This file is no longer available.",
  continueChat: "Continue the chat",
  // The first line of an email that takes replies. A reply is cut where its quote of this line starts.
  replyAbove: "Write your reply above this line",
  attachmentsLeftOut: (count: number, max: number) =>
    `${count === 1 ? "1 attachment was" : `${count} attachments were`} left out. The chat takes up to ${max} per email, of the types and sizes it allows.`,
  time: utcTime("en"),
};

export type VisitorWords = typeof en;

// French puts a no-break space before a colon, so the colon never starts a line.
const FR_COLON = "\u00a0:";

const fr: VisitorWords = {
  lead: (text) => `${text}${FR_COLON}`,
  hi: "Bonjour,",
  signOff: (team) => `À bientôt,\nL'équipe ${team}`,
  you: "Vous",
  team: (name) => `L'équipe ${name}`,
  quoteDeleted: "Message d'origine supprimé",
  quoteImage: "Une image",
  anImage: "A envoyé une image.",
  aFile: (name) => (name === null ? "A envoyé un fichier." : `A envoyé le fichier ${name}.`),
  linkWarning: `Le lien fonctionne pendant ${CHAT_LINK_DAYS} jours. Toute personne qui a ce lien peut lire la conversation et y répondre, alors ne transférez pas cet e-mail.`,
  gotThisBecause: (name) =>
    `Vous recevez cet e-mail car cette adresse a été utilisée pour échanger avec ${name}.`,
  stopHere: (stop) =>
    `Si ce n'était pas vous, ou si vous ne souhaitez plus recevoir ces e-mails, désinscrivez-vous ici${FR_COLON} ${stop}`,
  stopThem: "Ne plus recevoir ces e-mails",
  replySubject: (name) => `${name} a répondu à votre message`,
  repliedTo: (name) => `${name} a répondu à votre message${FR_COLON}`,
  replied: (who) => `${who} a répondu`,
  answerHere: (chat) => `Lisez la conversation et répondez ici${FR_COLON} ${chat}`,
  replyInChat: "Répondre dans le chat",
  transcriptSubject: (name) => `Votre conversation avec ${name}`,
  transcriptIntro: (name) => `Voici votre conversation avec ${name}, pour vos archives.`,
  transcriptSince: (name) =>
    `Voici votre conversation avec ${name} depuis la dernière transcription envoyée, pour vos archives.`,
  leftOut: (count) =>
    count === 1
      ? "1 message précédent n'est pas dans cet e-mail. Ouvrez le chat pour le lire."
      : `${count} messages précédents ne sont pas dans cet e-mail. Ouvrez le chat pour les lire.`,
  transcriptImage: "Image envoyée. Ouvrez le chat pour la voir.",
  transcriptFile: (name) => `Fichier ${name} envoyé. Ouvrez le chat pour le télécharger.`,
  imageGone: "Cette image n'est plus disponible.",
  fileGone: "Ce fichier n'est plus disponible.",
  continueChat: "Continuer la conversation",
  replyAbove: "Écrivez votre réponse au-dessus de cette ligne",
  attachmentsLeftOut: (count, max) =>
    `${count === 1 ? "1 pièce jointe n'a pas été ajoutée" : `${count} pièces jointes n'ont pas été ajoutées`}. Le chat accepte jusqu'à ${max} pièces jointes par e-mail, aux formats et aux tailles qu'il autorise.`,
  time: utcTime("fr"),
};

const es: VisitorWords = {
  lead: (text) => `${text}:`,
  hi: "Hola:",
  signOff: (team) => `Un saludo,\nEl equipo de ${team}`,
  you: "Tú",
  team: (name) => `El equipo de ${name}`,
  quoteDeleted: "Mensaje original eliminado",
  quoteImage: "Una imagen",
  anImage: "Envió una imagen.",
  aFile: (name) => (name === null ? "Envió un archivo." : `Envió el archivo ${name}.`),
  linkWarning: `El enlace funciona durante ${CHAT_LINK_DAYS} días. Cualquiera que lo tenga puede leer y responder, así que no reenvíes este correo.`,
  gotThisBecause: (name) =>
    `Recibes este correo porque se usó esta dirección para contactar con ${name}.`,
  stopHere: (stop) =>
    `Si no fuiste tú, o prefieres no recibir estos correos, puedes darte de baja aquí: ${stop}`,
  stopThem: "Dejar de recibir estos correos",
  replySubject: (name) => `${name} respondió a tu mensaje`,
  repliedTo: (name) => `${name} respondió a tu mensaje:`,
  replied: (who) => `${who} respondió`,
  answerHere: (chat) => `Lee la conversación y responde aquí: ${chat}`,
  replyInChat: "Responder en el chat",
  transcriptSubject: (name) => `Tu conversación con ${name}`,
  transcriptIntro: (name) => `Esta es tu conversación con ${name}, para que la guardes.`,
  transcriptSince: (name) =>
    `Esta es tu conversación con ${name} desde la última transcripción que te enviamos, para que la guardes.`,
  leftOut: (count) =>
    count === 1
      ? "1 mensaje anterior no está en este correo. Abre el chat para leerlo."
      : `${count} mensajes anteriores no están en este correo. Abre el chat para leerlos.`,
  transcriptImage: "Se envió una imagen. Abre el chat para verla.",
  transcriptFile: (name) => `Se envió el archivo ${name}. Abre el chat para descargarlo.`,
  imageGone: "Esta imagen ya no está disponible.",
  fileGone: "Este archivo ya no está disponible.",
  continueChat: "Continuar la conversación",
  replyAbove: "Escribe tu respuesta encima de esta línea",
  attachmentsLeftOut: (count, max) =>
    `${count === 1 ? "No se añadió 1 archivo adjunto" : `No se añadieron ${count} archivos adjuntos`}. El chat acepta hasta ${max} por correo, de los tipos y tamaños que permite.`,
  time: utcTime("es"),
};

const de: VisitorWords = {
  lead: (text) => `${text}:`,
  hi: "Guten Tag!",
  signOff: (team) => `Viele Grüße\nDas Team von ${team}`,
  you: "Sie",
  team: (name) => `Das Team von ${name}`,
  quoteDeleted: "Ursprüngliche Nachricht gelöscht",
  quoteImage: "Ein Bild",
  anImage: "Bild gesendet.",
  aFile: (name) => (name === null ? "Datei gesendet." : `Datei ${name} gesendet.`),
  linkWarning: `Der Link funktioniert ${CHAT_LINK_DAYS} Tage lang. Wer ihn hat, kann mitlesen und antworten. Leiten Sie diese E-Mail deshalb nicht weiter.`,
  gotThisBecause: (name) =>
    `Sie erhalten diese E-Mail, weil diese Adresse für eine Unterhaltung mit ${name} verwendet wurde.`,
  stopHere: (stop) =>
    `Falls Sie das nicht waren oder keine weiteren E-Mails möchten, können Sie sich hier abmelden: ${stop}`,
  stopThem: "Diese E-Mails abbestellen",
  replySubject: (name) => `${name} hat auf Ihre Nachricht geantwortet`,
  repliedTo: (name) => `${name} hat auf Ihre Nachricht geantwortet:`,
  replied: (who) => `${who} hat geantwortet`,
  answerHere: (chat) => `Lesen Sie die Unterhaltung und antworten Sie hier: ${chat}`,
  replyInChat: "Im Chat antworten",
  transcriptSubject: (name) => `Ihre Unterhaltung mit ${name}`,
  transcriptIntro: (name) => `Hier ist Ihre Unterhaltung mit ${name} für Ihre Unterlagen.`,
  transcriptSince: (name) =>
    `Hier sind die neuen Nachrichten aus Ihrer Unterhaltung mit ${name} seit dem letzten Chatprotokoll.`,
  leftOut: (count) =>
    count === 1
      ? "In dieser E-Mail fehlt eine frühere Nachricht. Öffnen Sie den Chat, um sie zu lesen."
      : `In dieser E-Mail fehlen ${count} frühere Nachrichten. Öffnen Sie den Chat, um sie zu lesen.`,
  transcriptImage: "Bild gesendet. Öffnen Sie den Chat, um es zu sehen.",
  transcriptFile: (name) => `Datei ${name} gesendet. Öffnen Sie den Chat, um sie herunterzuladen.`,
  imageGone: "Dieses Bild ist nicht mehr verfügbar.",
  fileGone: "Diese Datei ist nicht mehr verfügbar.",
  continueChat: "Unterhaltung fortsetzen",
  replyAbove: "Antworten Sie oberhalb dieser Zeile",
  attachmentsLeftOut: (count, max) =>
    `${count === 1 ? "1 Anhang wurde" : `${count} Anhänge wurden`} nicht übernommen. Pro E-Mail sind bis zu ${max} Anhänge möglich. Prüfen Sie auch Dateiformat und Größe.`,
  time: utcTime("de"),
};

const pt: VisitorWords = {
  lead: (text) => `${text}:`,
  hi: "Olá,",
  signOff: (team) => `Um abraço,\nA equipe ${team}`,
  you: "Você",
  team: (name) => `A equipe ${name}`,
  quoteDeleted: "Mensagem original apagada",
  quoteImage: "Uma imagem",
  anImage: "Enviou uma imagem.",
  aFile: (name) => (name === null ? "Enviou um arquivo." : `Enviou o arquivo ${name}.`),
  linkWarning: `O link é válido por ${CHAT_LINK_DAYS} dias. Não encaminhe este e-mail. Quem tiver o link pode ler a conversa e responder.`,
  gotThisBecause: (name) =>
    `Recebeu este e-mail porque alguém usou este endereço numa conversa com ${name}.`,
  stopHere: (stop) =>
    `Se não foi você ou se não quiser mais receber estes e-mails, cancele o envio aqui: ${stop}`,
  stopThem: "Parar de receber estes e-mails",
  replySubject: (name) => `${name} respondeu à sua mensagem`,
  repliedTo: (name) => `${name} respondeu à sua mensagem:`,
  replied: (who) => `${who} respondeu`,
  answerHere: (chat) => `Leia a conversa e responda aqui: ${chat}`,
  replyInChat: "Responder no chat",
  transcriptSubject: (name) => `Sua conversa com ${name}`,
  transcriptIntro: (name) => `Aqui está uma cópia da sua conversa com ${name}.`,
  transcriptSince: (name) =>
    `Aqui estão as novas mensagens da sua conversa com ${name} desde a última transcrição.`,
  leftOut: (count) =>
    count === 1
      ? "1 mensagem anterior não está neste e-mail. Abra o chat para lê-la."
      : `${count} mensagens anteriores não estão neste e-mail. Abra o chat para lê-las.`,
  transcriptImage: "Imagem enviada. Abra o chat para vê-la.",
  transcriptFile: (name) => `Arquivo ${name} enviado. Abra o chat para fazer o download.`,
  imageGone: "Esta imagem não está mais disponível.",
  fileGone: "Este arquivo não está mais disponível.",
  continueChat: "Continuar a conversa",
  replyAbove: "Escreva a sua resposta acima desta linha",
  attachmentsLeftOut: (count, max) =>
    `${count === 1 ? "1 anexo ficou" : `${count} anexos ficaram`} de fora. O chat aceita até ${max} anexos por e-mail. Há limites de formato e tamanho.`,
  time: utcTime("pt"),
};

const WORDS: Record<Locale, VisitorWords> = { en, fr, es, de, pt };

/** The marker line in every language, since a visitor's language may change between two emails. */
export const REPLY_MARKERS = Object.values(WORDS).map((words) => words.replyAbove);

/** The words for a visitor whose widget spoke this language, or English when it is not known. */
export const visitorWords = (locale: Locale | null): VisitorWords => WORDS[locale ?? "en"];
