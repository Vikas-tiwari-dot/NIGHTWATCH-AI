import { EventEmitter } from "node:events";
import { describe, expect, it, vi, afterEach } from "vitest";
import type { ChildProcess } from "node:child_process";
import { waitForChild } from "../src/run-child-with-timeout.js";

function fakeChild(pid = 12345) {
  const child = new EventEmitter() as ChildProcess;
  Object.defineProperty(child, "pid", { value: pid });
  child.kill = vi.fn(() => true);
  return child;
}

describe("child process timeout", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("returns the normal exit code when the child exits in time", async () => {
    const child = fakeChild();
    const killGroup = vi.fn();

    const result = waitForChild(child, 1000, 50, killGroup);
    child.emit("close", 0, null);

    await expect(result).resolves.toBe(0);
    expect(killGroup).not.toHaveBeenCalled();
  });

  it("sends SIGTERM when the timeout is reached", async () => {
    vi.useFakeTimers();

    const child = fakeChild();
    const killGroup = vi.fn();
    const result = waitForChild(child, 100, 50, killGroup);

    await vi.advanceTimersByTimeAsync(100);

    expect(killGroup).toHaveBeenCalledWith(-12345, "SIGTERM");

    child.emit("close", null, "SIGTERM");

    await expect(result).resolves.toBe(124);
  });

  it("sends SIGKILL if the child ignores SIGTERM", async () => {
    vi.useFakeTimers();

    const child = fakeChild();
    const killGroup = vi.fn();
    const result = waitForChild(child, 100, 50, killGroup);

    await vi.advanceTimersByTimeAsync(100);
    await vi.advanceTimersByTimeAsync(50);

    expect(killGroup).toHaveBeenNthCalledWith(1, -12345, "SIGTERM");
    expect(killGroup).toHaveBeenNthCalledWith(2, -12345, "SIGKILL");

    child.emit("close", null, "SIGKILL");

    await expect(result).resolves.toBe(124);
  });

  it("rejects when the child emits a spawn error", async () => {
    const child = fakeChild();
    const result = waitForChild(child, 1000);

    child.emit("error", new Error("spawn failed"));

    await expect(result).rejects.toThrow("spawn failed");
  });

  it("rejects invalid timeout values", async () => {
    const child = fakeChild();

    await expect(waitForChild(child, 0)).rejects.toThrow(
      "Child timeout must be positive."
    );
  });

  it("rejects when termination remains unconfirmed after SIGKILL", async () => {
    vi.useFakeTimers();

    const child = fakeChild();
    const killGroup = vi.fn();
    const result = waitForChild(child, 100, 50, killGroup, 25);

    const assertion = expect(result).rejects.toThrow(
      "Child termination unconfirmed"
    );

    await vi.advanceTimersByTimeAsync(175);
    await assertion;

    expect(killGroup).toHaveBeenNthCalledWith(1, -12345, "SIGTERM");
    expect(killGroup).toHaveBeenNthCalledWith(2, -12345, "SIGKILL");
    expect(child.listenerCount("close")).toBe(0);
    expect(child.listenerCount("error")).toBe(0);
  });

  it("rejects safely when SIGTERM cannot be sent", async () => {
    vi.useFakeTimers();
    const child = fakeChild();
    child.kill = vi.fn(() => false);
    const killGroup = vi.fn(() => {
      throw new Error("group signal failed");
    });

    const result = waitForChild(child, 100, 50, killGroup);
    const assertion = expect(result).rejects.toThrow(
      "Unable to terminate timed-out workflow child safely"
    );

    await vi.advanceTimersByTimeAsync(100);
    await assertion;
    expect(child.listenerCount("close")).toBe(0);
    expect(child.listenerCount("error")).toBe(0);
  });

  it("rejects safely when SIGKILL cannot be sent", async () => {
    vi.useFakeTimers();
    const child = fakeChild();
    const killGroup = vi.fn()
      .mockImplementationOnce(() => undefined)
      .mockImplementationOnce(() => {
        throw new Error("SIGKILL group failed");
      });
    child.kill = vi.fn(() => false);

    const result = waitForChild(child, 100, 50, killGroup);
    const assertion = expect(result).rejects.toThrow(
      "SIGKILL failed; workflow child state is unknown"
    );

    await vi.advanceTimersByTimeAsync(150);
    await assertion;
    expect(child.listenerCount("close")).toBe(0);
    expect(child.listenerCount("error")).toBe(0);
  });
});

describe("process-group cleanup after a timeout", () => {
  function fakeChild() {
    const child: any = new EventEmitter();
    child.pid = 4321;
    child.kill = vi.fn(() => true);
    return child;
  }

  it("also SIGKILLs the group when the leader exits on SIGTERM but descendants may remain", async () => {
    vi.useFakeTimers();

    try {
      const child = fakeChild();
      const killGroup = vi.fn();
      const result = waitForChild(child, 1000, 5000, killGroup, 5000);

      await vi.advanceTimersByTimeAsync(1000);
      child.emit("close", 0, null);

      await expect(result).resolves.toBe(124);
      expect(killGroup.mock.calls).toEqual([
        [-4321, "SIGTERM"],
        [-4321, "SIGKILL"]
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("tolerates the group already being gone", async () => {
    vi.useFakeTimers();

    try {
      const child = fakeChild();
      const killGroup = vi
        .fn()
        .mockImplementationOnce(() => undefined)
        .mockImplementationOnce(() => {
          throw Object.assign(new Error("no such process"), { code: "ESRCH" });
        });
      const result = waitForChild(child, 1000, 5000, killGroup, 5000);

      await vi.advanceTimersByTimeAsync(1000);
      child.emit("close", null, "SIGTERM");

      await expect(result).resolves.toBe(124);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not signal the group when the child exits normally before the timeout", async () => {
    vi.useFakeTimers();

    try {
      const child = fakeChild();
      const killGroup = vi.fn();
      const result = waitForChild(child, 1000, 5000, killGroup, 5000);

      child.emit("close", 0, null);

      await expect(result).resolves.toBe(0);
      expect(killGroup).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});
