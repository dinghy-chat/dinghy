// The calls to Shipmail that send emails to visitors from a team's own domain.

import { z } from "zod";
import type { SenderRecord } from "./db/schema.ts";
import { type Mail, type NamedAddress, RecipientRefusedError } from "./mailer.ts";
import { MINUTE_MS } from "./time.ts";

/** The Shipmail organization that holds the teams' domains. Dinghy adds and deletes domains in it. */
export interface ShipmailSending {
  /** Shipmail's API, with no slash at the end. */
  apiBase: string;
  apiKey: string;
  /** Signs Shipmail's events about bounces and spam reports. */
  webhookSecret: string;
  /** Where answers go when an email names no reply address. Shipmail asks for one. */
  replyTo: string;
}

/** Each call but a send. Making a domain takes a few seconds. */
const TIMEOUT_MS = 30_000;
/** How long sends stop when Shipmail says that it is busy but not for how long. */
const BUSY_MS = MINUTE_MS;

export interface SendingDomain {
  id: string;
  name: string;
  isVerified: boolean;
  records: SenderRecord[];
}

const domainAnswer = z
  .object({
    id: z.string().min(1),
    name: z.string(),
    status: z.string(),
    dns_records: z.array(
      z.object({
        type: z.string(),
        host: z.string(),
        value: z.string(),
        priority: z.number().nullable(),
        status: z.string(),
      }),
    ),
  })
  .transform(
    ({ id, name, status, dns_records }): SendingDomain => ({
      id,
      name,
      isVerified: status === "verified",
      records: dns_records.map(({ status: found, ...record }) => ({
        ...record,
        isFound: found === "verified",
      })),
    }),
  );

const errorAnswer = z.object({
  error: z.object({
    code: z.string().optional(),
    details: z.array(z.object({ code: z.string().optional() })).optional(),
  }),
});

/** An answer that is not a success, with the codes in it. */
class ShipmailError extends Error {
  readonly status: number;
  readonly codes: string[];
  /** From the Retry-After header. */
  readonly retryAfterMs: number | null;
  constructor(response: Response, codes: string[], call: string) {
    const { status } = response;
    super(`Shipmail answered ${status} to ${call}${codes.length ? `: ${codes.join(", ")}` : ""}`);
    this.status = status;
    const seconds = Number(response.headers.get("retry-after"));
    this.retryAfterMs = seconds > 0 ? seconds * 1000 : null;
    this.codes = codes;
  }
}

/** Shipmail takes only so many emails a minute from the whole server, and that limit is reached. */
export class ShipmailBusyError extends Error {
  readonly until: Date;
  constructor(until: Date) {
    super("Shipmail takes no more emails for now");
    this.until = until;
  }
}

/** One email to one visitor from a team's address. */
export interface OwnAddressMail extends Mail {
  from: string;
  to: string;
  headers?: Record<string, string> | undefined;
  replyTo?: NamedAddress | undefined;
  /** Names the email in Shipmail's events. Shipmail sends one email for each reference. */
  reference: string;
}

export function createShipmailSending({ apiBase, apiKey, replyTo }: ShipmailSending) {
  let busyUntil = 0;
  const call = async (
    method: string,
    path: string,
    { body, signal }: { body?: unknown; signal?: AbortSignal } = {},
  ): Promise<unknown> => {
    const response = await fetch(`${apiBase}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${apiKey}`,
        ...(body !== undefined && { "content-type": "application/json" }),
      },
      body: body === undefined ? null : JSON.stringify(body),
      signal: signal ?? AbortSignal.timeout(TIMEOUT_MS),
    });
    const text = await response.text();
    if (response.ok) return text === "" ? null : JSON.parse(text);
    let answer: unknown;
    try {
      answer = JSON.parse(text);
    } catch {
      // A proxy's own error page has no codes.
    }
    const { data } = errorAnswer.safeParse(answer);
    const codes = [data?.error.code, ...(data?.error.details ?? []).map(({ code }) => code)];
    throw new ShipmailError(
      response,
      codes.filter((code) => code !== undefined),
      `${method} ${path.split("?")[0]}`,
    );
  };

  const domains = async () =>
    z.object({ data: z.array(domainAnswer) }).parse(await call("GET", "/transactional-domains"))
      .data;

  /** Deletes a domain and the senders on it. One that is gone is done. */
  const removeDomain = async (domainId: string) => {
    await call("DELETE", `/transactional-domains/${domainId}?delete_senders=true`).catch(
      (error: unknown) => {
        if (!(error instanceof ShipmailError && error.status === 404)) throw error;
      },
    );
  };

  return {
    /** Every domain of the organization. */
    domains,
    removeDomain,

    /**
     * Makes a domain with a new key. One with the same name goes first, or the records that another
     * workspace put in DNS for it would prove the domain for this one.
     */
    async createDomain(name: string): Promise<SendingDomain | "invalid" | "taken"> {
      const before = (await domains()).find((domain) => domain.name === name);
      if (before !== undefined) await removeDomain(before.id);
      try {
        const body = { root_domain: name, subdomain: null };
        return domainAnswer.parse(await call("POST", "/transactional-domains", { body }));
      } catch (error) {
        if (!(error instanceof ShipmailError)) throw error;
        if (error.status === 422) return "invalid";
        if (error.status === 409) return "taken";
        throw error;
      }
    },

    /**
     * Looks for the DNS records now, instead of at Shipmail's next check. Null when it may not:
     * Shipmail allows one a minute for the whole server.
     */
    async verify(domainId: string): Promise<SendingDomain | null> {
      try {
        return domainAnswer.parse(await call("POST", `/transactional-domains/${domainId}/verify`));
      } catch (error) {
        if (error instanceof ShipmailError && error.status === 429) return null;
        throw error;
      }
    },

    /** Lets a verified domain send from this address. One that was there already is fine. */
    async createSender(domainId: string, address: string, name: string): Promise<void> {
      await call("POST", "/transactional-senders", {
        body: {
          domain_id: domainId,
          local_part: address.slice(0, address.lastIndexOf("@")),
          display_name: name,
          reply_to: replyTo,
        },
      });
    },

    /**
     * Sends one email. "refused" means that Shipmail took nothing, so it can go another way. Any
     * other failure throws, as the email may have gone: sending it again with the same reference
     * is safe. Throws ShipmailBusyError without a call while Shipmail takes no more.
     */
    async send(mail: OwnAddressMail, signal?: AbortSignal): Promise<"sent" | "refused"> {
      if (Date.now() < busyUntil) throw new ShipmailBusyError(new Date(busyUntil));
      const body = {
        from: mail.from,
        to: [mail.to],
        subject: mail.subject,
        text: mail.body,
        html: mail.html,
        ...(mail.replyTo && { reply_to: mail.replyTo }),
        ...(mail.headers && {
          headers: Object.entries(mail.headers).map(([name, value]) => ({ name, value })),
        }),
        client_reference: mail.reference,
      };
      try {
        await call("POST", "/messages", { body, ...(signal && { signal }) });
        return "sent";
      } catch (error) {
        if (!(error instanceof ShipmailError)) throw error;
        if (error.codes.includes("recipient_suppressed")) throw new RecipientRefusedError(error);
        if (error.status === 429) {
          busyUntil = Date.now() + (error.retryAfterMs ?? BUSY_MS);
          throw new ShipmailBusyError(new Date(busyUntil));
        }
        // 408 and 409 say that a request may still be running.
        const isRefused = error.status < 500 && error.status !== 408 && error.status !== 409;
        if (!isRefused) throw error;
        return "refused";
      }
    },
  };
}

export type ShipmailSender = ReturnType<typeof createShipmailSending>;
