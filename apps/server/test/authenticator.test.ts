import { base32 } from "@better-auth/utils/base32";
import { createOTP } from "@better-auth/utils/otp";
import { afterEach, expect, test, vi } from "vitest";
import { authenticatorCode } from "./authenticator.ts";

const KEY = "JBSWY3DPEHPK3PXP";
const STEP_START = Date.UTC(2026, 0, 1);

afterEach(() => {
  vi.useRealTimers();
});

test("the code of the step before is still taken when the step changes during the request", async () => {
  vi.useFakeTimers({ now: STEP_START + 29_900 });
  const made = authenticatorCode(KEY, -1);
  await vi.advanceTimersByTimeAsync(1_000);
  const taken = await createOTP(base32.decode(KEY), { digits: 6, period: 30 }).verify(await made, {
    window: 1,
  });
  expect(taken).toBe(true);
});
