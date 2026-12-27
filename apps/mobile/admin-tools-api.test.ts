import { fetch } from "expo/fetch";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { jsonResponse, session } from "./api-fixture.ts";
import { DinghyApi } from "./src/api.ts";

vi.mock("expo/fetch", () => ({ fetch: vi.fn() }));

const mockedFetch = vi.mocked(fetch);

beforeEach(() => {
  mockedFetch.mockReset();
});

describe("mobile admin tools API", () => {
  test("requests the workspace’s HTML install snippet with the native session", async () => {
    const snippet = {
      framework: "html",
      code: '<script src="https://chat.example.com/widget/loader.js" data-key="wk_public" async></script>',
      file: "Every page's HTML",
      placement: "Before </body>",
      notes: ["Add it on every page."],
      publicKey: "wk_public",
      serverUrl: "https://chat.example.com",
    };
    mockedFetch.mockResolvedValue(jsonResponse(snippet));

    await expect(new DinghyApi(session).installSnippet()).resolves.toEqual(snippet);
    expect(mockedFetch).toHaveBeenCalledWith(
      "https://chat.example.com/v1/operator/workspaces/workspace-1/install/snippet?framework=html",
      expect.objectContaining({
        credentials: "omit",
        headers: expect.objectContaining({ Cookie: session.session, Origin: session.origin }),
      }),
    );
  });

  test("uses the native operator session for label CRUD", async () => {
    const label = { id: "label-1", name: "Billing", color: "orange" as const };
    mockedFetch
      .mockResolvedValueOnce(jsonResponse({ labels: [label] }))
      .mockResolvedValueOnce(jsonResponse(label))
      .mockResolvedValueOnce(jsonResponse({ ...label, name: "Payments" }))
      .mockResolvedValueOnce(jsonResponse({ ok: true }));
    const api = new DinghyApi(session);

    await api.labels();
    await api.addLabel({ name: label.name, color: label.color });
    await api.changeLabel(label.id, { name: "Payments", color: label.color });
    await api.deleteLabel(label.id);

    const base = "https://chat.example.com/v1/operator/workspaces/workspace-1/labels";
    expect(mockedFetch).toHaveBeenNthCalledWith(
      1,
      base,
      expect.objectContaining({
        headers: expect.objectContaining({ Cookie: session.session, Origin: session.origin }),
      }),
    );
    expect(mockedFetch).toHaveBeenNthCalledWith(
      2,
      base,
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ name: "Billing", color: "orange" }),
      }),
    );
    expect(mockedFetch).toHaveBeenNthCalledWith(
      3,
      `${base}/label-1`,
      expect.objectContaining({
        method: "PATCH",
        body: JSON.stringify({ name: "Payments", color: "orange" }),
      }),
    );
    expect(mockedFetch).toHaveBeenNthCalledWith(
      4,
      `${base}/label-1`,
      expect.objectContaining({ method: "DELETE" }),
    );
  });
});
