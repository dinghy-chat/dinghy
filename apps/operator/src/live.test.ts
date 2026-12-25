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
  let page: EventTarget;
  beforeEach(() => {
    vi.useFakeTimers();
    page = new EventTarget();
    vi.stubGlobal("addEventListener", page.addEventListener.bind(page));
    vi.stubGlobal("removeEventListener", page.removeEventListener.bind(page));
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  /** Starts a wait, and returns a mock that is called when it ends. */
  function start(ms: number, signal = new AbortController().signal) {
    const ended = vi.fn();
    void waitForRetry(ms, signal).then(ended);
    return ended;
  }

  test("lasts its whole time while the browser says nothing", async () => {
    const ended = start(30_000);
    await vi.advanceTimersByTimeAsync(29_999);
    expect(ended).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(ended).toHaveBeenCalledExactlyOnceWith(false);
  });

  test("ends within a second of the network's return, and not at the same time in each tab", async () => {
    vi.spyOn(Math, "random").mockReturnValueOnce(0.2).mockReturnValueOnce(0.9);
    const [first, second] = [start(30_000), start(30_000)];
    page.dispatchEvent(new Event("online"));
    await vi.advanceTimersByTimeAsync(200);
    expect(first).toHaveBeenCalledExactlyOnceWith(true);
    expect(second).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(700);
    expect(second).toHaveBeenCalledOnce();
  });

  test("never gets longer because the network came back", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0.9);
    const ended = start(100);
    page.dispatchEvent(new Event("online"));
    await vi.advanceTimersByTimeAsync(100);
    expect(ended).toHaveBeenCalledExactlyOnceWith(true);
  });

  test("leaves no listener behind, however it ends", async () => {
    const random = vi.spyOn(Math, "random");
    const controller = new AbortController();
    start(1000);
    await vi.advanceTimersByTimeAsync(1000);
    start(30_000, controller.signal);
    // The tab was hidden or signed out.
    controller.abort();
    page.dispatchEvent(new Event("online"));
    expect(random).not.toHaveBeenCalled();

    // A network that flaps during one wait asks for one try.
    start(30_000);
    page.dispatchEvent(new Event("online"));
    page.dispatchEvent(new Event("online"));
    expect(random).toHaveBeenCalledOnce();
  });
});
