// Licensed under the Dinghy Enterprise License. See ee/LICENSE.
import { randomInt } from "node:crypto";
import { ORIGIN, type Server } from "../../../apps/server/test/requests.ts";

export const newIp = () => `10.${randomInt(256)}.${randomInt(256)}.${randomInt(256)}`;

/** Share a client's limits across requests, or use a fresh address for each request. */
export const cloudRequests =
  (address?: string) =>
  (
    server: Server,
    method: string,
    path: string,
    {
      cookie,
      body,
      from = address ?? newIp(),
    }: { cookie?: string; body?: unknown; from?: string } = {},
  ) =>
    server.request(path, {
      method,
      headers: {
        origin: ORIGIN,
        "x-forwarded-for": from,
        ...(cookie === undefined ? {} : { cookie }),
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

export const deliver = (server: Server, event: { payload: string; signature: string }) =>
  server.request("/v1/stripe/webhook", {
    method: "POST",
    headers: { "content-type": "application/json", "stripe-signature": event.signature },
    body: event.payload,
  });

export const sessionIdOf = (body: unknown) => (body as { url: string }).url.split("/").at(-1) ?? "";
