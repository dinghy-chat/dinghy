import nodemailer from "nodemailer";
import type { Logger } from "pino";
import type { EmailFailure } from "./db/schema.ts";
import { safeErrorFields } from "./errors.ts";

/** An address with a display name. The mailer quotes or encodes the name, whatever it holds. */
export interface NamedAddress {
  name: string;
  address: string;
}

/** What an email can carry beside its text. */
export interface MailExtras {
  /** A second version of the same email, for mail apps that show HTML. */
  html?: string | undefined;
  headers?: Record<string, string> | undefined;
  replyTo?: NamedAddress | undefined;
}

export interface Mailer {
  send(to: string, subject: string, text: string, extras?: MailExtras): Promise<void>;
}

/** One email, as the builders in letter.ts make them: its text, and the same in HTML. */
export interface Mail {
  subject: string;
  body: string;
  html: string;
}

/**
 * Sends one email after the answer, and logs a failure: what committed stays, whatever the mail
 * server does. Without a mailer, it sends nothing.
 */
export function sendQuietly(
  mailer: Mailer | undefined,
  logger: Logger,
  to: string,
  mail: Mail,
): void {
  mailer?.send(to, mail.subject, mail.body, { html: mail.html }).catch((err: unknown) => {
    logSendFailure(logger, err, "could not send an email");
  });
}

// An enhanced status code 5.7.x is a policy refusal, such as spam or a failed DMARC check, which
// is about the sender and not the address.
const POLICY_REFUSAL = /\b5\.7\.\d{1,3}\b/;

/** The address of the person an email goes to takes no mail, such as one that bounced before. */
export class RecipientRefusedError extends Error {
  constructor(cause: unknown) {
    super("The address takes no mail", { cause });
  }
}

/**
 * The mail server refused the address itself, such as a mailbox that does not exist or a reserved
 * test domain. Some servers refuse it only after the message, with a 550.
 */
export function recipientRejected(err: unknown): boolean {
  if (err instanceof RecipientRefusedError) return true;
  if (typeof err !== "object" || err === null || !("code" in err) || !("responseCode" in err)) {
    return false;
  }
  const { code, responseCode } = err;
  if (typeof responseCode !== "number") return false;
  if (code === "EENVELOPE") return responseCode >= 500;
  const response = "response" in err && typeof err.response === "string" ? err.response : "";
  return code === "EMESSAGE" && responseCode === 550 && !POLICY_REFUSAL.test(response);
}

/** Store a reason the team can act on, never the mail server's response or the address. */
export function emailFailureReason(err: unknown): EmailFailure {
  if (err instanceof RecipientRefusedError) return "suppressed";
  if (err instanceof Error && err.name === "TimeoutError") return "timeout";
  if (typeof err !== "object" || err === null) return "unknown";
  const code = "code" in err ? err.code : null;
  if (code === "EAUTH") return "authentication";
  if (code === "ETIMEDOUT") return "timeout";
  if (code === "ECONNECTION" || code === "ESOCKET" || code === "EDNS") return "connection";
  if ("response" in err && typeof err.response === "string" && POLICY_REFUSAL.test(err.response))
    return "policy";
  if ("responseCode" in err && typeof err.responseCode === "number") {
    if (err.responseCode >= 400 && err.responseCode < 500) return "temporary";
    if (err.responseCode >= 500 && err.responseCode < 600) return "rejected";
  }
  return "unknown";
}

/**
 * Logs a failed send. An address that refuses mail is what someone typed, not a fault in the
 * server, so it is a warning and stays out of the error reports.
 */
export function logSendFailure(logger: Logger, err: unknown, message: string): void {
  if (recipientRejected(err)) logger.warn(safeErrorFields(err), message);
  else logger.error(safeErrorFields(err), message);
}

/** SMTP connections open at once. The worker sends no more emails than this at a time. */
export const MAIL_CONNECTIONS = 3;

/**
 * Sends mail through the SMTP server in the settings. Self-hosting works without one. A command
 * that sends one email and exits passes `pool: false`, so no open connection keeps it running.
 */
export function createMailer(smtpUrl: string, from: string, { pool = true } = {}): Mailer {
  // One pooled connection set, so each email does not open and secure its own. The socket timeouts
  // end a stalled send inside nodemailer, before the worker's own limit, so its connection frees up.
  const transport = nodemailer.createTransport({
    url: smtpUrl,
    pool,
    maxConnections: MAIL_CONNECTIONS,
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 15_000,
  });
  return {
    async send(to, subject, text, { html, headers, replyTo } = {}) {
      await transport.sendMail({
        from,
        to,
        subject,
        text,
        ...(html !== undefined && { html }),
        ...(headers !== undefined && { headers }),
        ...(replyTo !== undefined && { replyTo }),
      });
    },
  };
}
