import { generateKeyPairSync } from "node:crypto";
import { connect, createServer } from "node:http2";
import type { AddressInfo } from "node:net";
import { describe, expect, test } from "vitest";
import { apnsBody, createNativePush, fcmBody, type NativePushPayload } from "./native-push.ts";

const payload: NativePushPayload = {
  title: "Acme",
  body: "A visitor wrote.",
  tag: "workspace:42",
  url: "/?workspace=workspace&conversation=conversation",
  workspaceId: "workspace",
  conversationId: "conversation",
  operatorId: "operator",
  canReply: true,
};

describe("native push", () => {
  test("APNs and FCM payloads include explicit cold-start routing fields", () => {
    expect(JSON.parse(apnsBody(payload))).toEqual({
      aps: {
        alert: { title: payload.title, body: payload.body },
        sound: "default",
        "thread-id": payload.conversationId,
        category: "conversation",
      },
      body: {
        tag: payload.tag,
        url: payload.url,
        workspaceId: payload.workspaceId,
        conversationId: payload.conversationId,
        operatorId: payload.operatorId,
      },
    });
    expect(JSON.parse(fcmBody("device", payload))).toEqual({
      message: {
        token: "device",
        data: {
          tag: payload.tag,
          url: payload.url,
          workspaceId: payload.workspaceId,
          conversationId: payload.conversationId,
          operatorId: payload.operatorId,
          title: payload.title,
          message: payload.body,
          categoryId: "conversation",
          channelId: "conversations",
        },
        android: { priority: "high" },
      },
    });
  });

  test("Android draws an alert with Reply from data alone, so the button shows with the app closed", () => {
    const { message } = JSON.parse(fcmBody("device", payload));
    expect(message).not.toHaveProperty("notification");
    expect(message.android).not.toHaveProperty("notification");
    // FCM refuses a message whose data holds anything but strings.
    for (const value of Object.values(message.data)) expect(value).toBeTypeOf("string");
  });

  test("an Android alert about the account stays a plain alert with no conversation", () => {
    const { conversationId: _, workspaceId: __, ...account } = payload;
    const plain = { ...account, tag: "two-factor-removal", url: "/", canReply: false };
    expect(JSON.parse(fcmBody("device", plain))).toEqual({
      message: {
        token: "device",
        notification: { title: payload.title, body: payload.body },
        data: { tag: "two-factor-removal", url: "/", operatorId: payload.operatorId },
        android: {
          priority: "high",
          notification: { tag: "two-factor-removal", channel_id: "conversations" },
        },
      },
    });
  });

  test("an APNs alert carries the count for the app's icon", () => {
    expect(JSON.parse(apnsBody({ ...payload, badge: 0 })).aps.badge).toBe(0);
  });

  test("an alert that takes no reply has no Reply button", () => {
    const note = { ...payload, canReply: false };
    expect(JSON.parse(apnsBody(note)).aps).not.toHaveProperty("category");
    expect(JSON.parse(fcmBody("device", note)).message.data).not.toHaveProperty("categoryId");
  });

  test("APNs alerts share one connection, and a lost one is replaced", async () => {
    const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const paths: (string | undefined)[] = [];
    const server = createServer((request, response) => {
      paths.push(request.url);
      response.writeHead(request.url?.endsWith("gone") ? 410 : 200).end();
    });
    const sessions: { destroy(): void }[] = [];
    server.on("session", (session) => sessions.push(session));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    const push = createNativePush(
      {
        apns: {
          teamId: "team",
          keyId: "key",
          bundleId: "chat.example",
          environment: "sandbox",
          privateKey: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
        },
      },
      fetch,
      () => connect(`http://127.0.0.1:${port}`),
    );
    const send = (token: string) => push?.send({ provider: "apns", token }, payload);
    try {
      expect(await Promise.all([send("one"), send("two")])).toEqual(["sent", "sent"]);
      expect(await send("gone")).toBe("gone");
      expect(sessions).toHaveLength(1);
      sessions[0]?.destroy();
      // The first send after the loss may still find the old connection, and the worker retries it.
      await expect.poll(() => send("three")).toBe("sent");
      expect(sessions).toHaveLength(2);
      expect(paths).toContain("/3/device/three");
    } finally {
      for (const session of sessions) session.destroy();
      await new Promise((resolve) => server.close(resolve));
    }
  });

  test("FCM waits for a send, shares authorization and removes unregistered tokens", async () => {
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const calls: { url: string; init?: RequestInit }[] = [];
    const request = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, ...(init === undefined ? {} : { init }) });
      if (url === "https://oauth2.googleapis.com/token") {
        return Response.json({ access_token: "access", expires_in: 3600 });
      }
      return Response.json(
        { error: { details: [{ errorCode: "UNREGISTERED" }] } },
        { status: 400 },
      );
    }) as typeof fetch;
    const push = createNativePush(
      {
        fcm: {
          projectId: "project",
          clientEmail: "push@example.com",
          privateKey: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
        },
      },
      request,
    );

    expect(calls).toEqual([]);
    await expect(
      Promise.all([
        push?.send({ provider: "fcm", token: "device-token-one" }, payload),
        push?.send({ provider: "fcm", token: "device-token-two" }, payload),
      ]),
    ).resolves.toEqual(["gone", "gone"]);
    expect(calls.map((call) => call.url)).toEqual([
      "https://oauth2.googleapis.com/token",
      "https://fcm.googleapis.com/v1/projects/project/messages:send",
      "https://fcm.googleapis.com/v1/projects/project/messages:send",
    ]);
    const sent = calls.slice(1).map((call) => JSON.parse(String(call.init?.body)));
    expect(sent.map(({ message }) => message.token).sort()).toEqual([
      "device-token-one",
      "device-token-two",
    ]);
    for (const body of sent) expect(body).toEqual(JSON.parse(fcmBody(body.message.token, payload)));
  });

  test("an empty native configuration enables no provider", () => {
    expect(createNativePush({})).toBeUndefined();
  });
});
