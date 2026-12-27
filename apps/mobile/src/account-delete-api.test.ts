import { fetch } from "expo/fetch";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { jsonResponse, session } from "../api-fixture.ts";
import { ApiError, DinghyApi } from "./api.ts";

vi.mock("expo/fetch", () => ({ fetch: vi.fn() }));

const mockedFetch = vi.mocked(fetch);

beforeEach(() => {
  mockedFetch.mockReset();
});

describe("mobile account delete API", () => {
  test("sends the typed email with the native session, and returns whether it is gone", async () => {
    mockedFetch.mockResolvedValue(jsonResponse({ deleted: false }));
    await expect(new DinghyApi(session).deleteAccount("ana@example.com")).resolves.toEqual({
      deleted: false,
    });
    expect(mockedFetch).toHaveBeenCalledWith(
      "https://chat.example.com/v1/operator/account/delete",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ email: "ana@example.com" }),
        headers: expect.objectContaining({ Cookie: session.session, Origin: session.origin }),
      }),
    );
  });

  test("keeps the server's refusal code", async () => {
    mockedFetch.mockResolvedValue(
      jsonResponse({ error: { code: "last_workspace", message: "Last workspace." } }, 409),
    );
    const refused = await new DinghyApi(session).deleteAccount("ana@example.com").catch((e) => e);
    expect(refused).toBeInstanceOf(ApiError);
    expect(refused).toMatchObject({ status: 409, code: "last_workspace" });
  });
});
