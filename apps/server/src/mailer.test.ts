import PostalMime from "postal-mime";
import { expect, test } from "vitest";
import { fakeSmtp } from "../test/smtp.ts";
import {
  createMailer,
  emailFailureReason,
  RecipientRefusedError,
  recipientRejected,
} from "./mailer.ts";

test("the Reply-To keeps a name with quotes and non-ASCII as it was", async () => {
  const smtp = await fakeSmtp();
  try {
    const replyTo = {
      name: 'Café "Le Coin" <Paris>, Ltd.',
      address: "reply+a.b@reply.example.com",
    };
    await createMailer(smtp.url, "hello@example.com", { pool: false }).send(
      "ada@example.com",
      "Hi",
      "Hello",
      { replyTo },
    );
    const email = await PostalMime.parse(smtp.received[0] ?? "");
    expect(email.replyTo).toEqual([replyTo]);
  } finally {
    smtp.close();
  }
});

test.each([
  [
    "refuses the address after the message",
    "550 Reserved test domains cannot receive live email.",
    true,
  ],
  ["refuses the message as spam", "550 5.7.1 Message rejected as spam", false],
  ["fails for a while", "451 Try again later", false],
])("a mail server that %s", async (_, endOfMessage, refused) => {
  const smtp = await fakeSmtp({ endOfMessage });
  try {
    const sent = createMailer(smtp.url, "hello@example.com", { pool: false }).send(
      "ada@example.com",
      "Hi",
      "Hello",
    );
    await expect(sent).rejects.toMatchObject({ response: endOfMessage });
    const err = await sent.catch((error: unknown) => error);
    expect(recipientRejected(err)).toBe(refused);
  } finally {
    smtp.close();
  }
});

test.each([
  [new RecipientRefusedError(new Error("private")), "suppressed"],
  [{ code: "EENVELOPE", responseCode: 550 }, "rejected"],
  [{ code: "EMESSAGE", responseCode: 550, response: "550 5.7.1 Blocked" }, "policy"],
  [{ code: "EAUTH", responseCode: 535 }, "authentication"],
  [{ code: "ETIMEDOUT" }, "timeout"],
  [new DOMException("deadline", "TimeoutError"), "timeout"],
  [{ code: "ECONNECTION" }, "connection"],
  [new Error("private"), "unknown"],
] as const)("the receipt classifies %j as %s", (error, reason) => {
  expect(emailFailureReason(error)).toBe(reason);
});
