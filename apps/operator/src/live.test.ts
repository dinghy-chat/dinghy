import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { isCampaignChange, waitForRetry } from "./live.ts";

test("campaigns load again for their own changes, and not for each chat message", () => {
  expect(isCampaignChange("campaign.updated")).toBe(true);
  expect(isCampaignChange("outbound_message.replied")).toBe(true);
  // A save of the settings for every campaign.
  expect(isCampaignChange("workspace.changed")).toBe(true);
  expect(isCampaignChange("message.created")).toBe(false);
  expect(isCampaignChange("conversation.closed")).toBe(false);
});

describe("the wait before the stream's next try", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  /** Starts a wait, and returns a mock that is called when it ends. */
  function start(ms: number, online: AbortSignal) {
    const ended = vi.fn();
    void waitForRetry(ms, online).then(ended);
    return ended;
  }

  test("lasts its whole time while the browser says nothing", async () => {
    const ended = start(30_000, new AbortController().signal);
    await vi.advanceTimersByTimeAsync(29_999);
    expect(ended).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(ended).toHaveBeenCalledOnce();
  });

  test("ends within a second of the network's return, and not at the same time in each tab", async () => {
    vi.spyOn(Math, "random").mockReturnValueOnce(0.2).mockReturnValueOnce(0.9);
    const online = new AbortController();
    const [first, second] = [start(30_000, online.signal), start(30_000, online.signal)];
    await vi.advanceTimersByTimeAsync(10_000);
    online.abort();
    await vi.advanceTimersByTimeAsync(200);
    expect(first).toHaveBeenCalledOnce();
    expect(second).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(700);
    expect(second).toHaveBeenCalledOnce();
  });

  test("is short when the network came back while the last try was failing", async () => {
    const ended = start(30_000, AbortSignal.abort());
    await vi.advanceTimersByTimeAsync(1000);
    expect(ended).toHaveBeenCalledOnce();
  });

  test("never gets longer because the network came back", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0.9);
    const ended = start(100, AbortSignal.abort());
    await vi.advanceTimersByTimeAsync(100);
    expect(ended).toHaveBeenCalledOnce();
  });
});
