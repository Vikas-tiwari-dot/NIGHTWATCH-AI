import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startParentWatchdog } from "../src/parent-watchdog.js";

describe("parent watchdog", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("does nothing when the runner PID is not provided", () => {
    expect(startParentWatchdog({ env: {} })).toBeUndefined();
  });

  it.each(["abc", "0", "1", "-5", "1.5", ""])(
    "rejects an invalid runner PID %j",
    (value) => {
      expect(() =>
        startParentWatchdog({ env: { NIGHTWATCH_RUNNER_PID: value } })
      ).toThrow(/must be a process ID greater than 1/);
    }
  );

  it("keeps the workflow running while the runner is alive", async () => {
    const terminate = vi.fn();
    const isAlive = vi.fn().mockReturnValue(true);

    startParentWatchdog({
      env: { NIGHTWATCH_RUNNER_PID: "4242" },
      intervalMs: 1000,
      isAlive,
      terminate
    });

    await vi.advanceTimersByTimeAsync(5000);

    expect(isAlive).toHaveBeenCalledWith(4242);
    expect(isAlive).toHaveBeenCalledTimes(5);
    expect(terminate).not.toHaveBeenCalled();
  });

  it("terminates exactly once when the runner is confirmed gone", async () => {
    const terminate = vi.fn();
    let alive = true;

    startParentWatchdog({
      env: { NIGHTWATCH_RUNNER_PID: "4242" },
      intervalMs: 1000,
      isAlive: () => alive,
      terminate
    });

    await vi.advanceTimersByTimeAsync(2000);
    alive = false;
    await vi.advanceTimersByTimeAsync(5000);

    expect(terminate).toHaveBeenCalledOnce();
  });

  it("does not terminate when the liveness check itself fails", async () => {
    const terminate = vi.fn();

    startParentWatchdog({
      env: { NIGHTWATCH_RUNNER_PID: "4242" },
      intervalMs: 1000,
      isAlive: () => {
        throw new Error("unexpected");
      },
      terminate
    });

    await vi.advanceTimersByTimeAsync(3000);

    expect(terminate).not.toHaveBeenCalled();
  });

  it("never keeps the process alive by itself", () => {
    const timer = startParentWatchdog({
      env: { NIGHTWATCH_RUNNER_PID: "4242" },
      isAlive: () => true,
      terminate: vi.fn()
    });

    expect(timer?.hasRef()).toBe(false);
    clearInterval(timer);
  });
});
