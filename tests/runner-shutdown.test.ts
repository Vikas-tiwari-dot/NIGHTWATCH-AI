import { describe, expect, it, vi } from "vitest";
import type { ChildProcess } from "node:child_process";
import { createShutdownController } from "../src/runner-shutdown.js";

function fakeChild(pid: number | null = 12345) {
  return {
    pid: pid === null ? undefined : pid,
    kill: vi.fn(() => true)
  } as unknown as ChildProcess;
}

describe("production shutdown controller", () => {
  it("requests graceful shutdown on the first signal", () => {
    const child = fakeChild();
    const controller = createShutdownController({
      getActiveChild: () => child,
      log: vi.fn(),
      error: vi.fn()
    });

    controller.handleSignal("SIGINT");

    expect(controller.isStopping()).toBe(true);
    expect(controller.getSignalCount()).toBe(1);
    expect(child.kill).not.toHaveBeenCalled();
  });

  it("kills the child process group on the second signal", () => {
    const child = fakeChild();
    const killProcessGroup = vi.fn();

    const controller = createShutdownController({
      getActiveChild: () => child,
      killProcessGroup,
      log: vi.fn(),
      error: vi.fn()
    });

    controller.handleSignal("SIGINT");
    controller.handleSignal("SIGTERM");

    expect(controller.getSignalCount()).toBe(2);
    expect(killProcessGroup).toHaveBeenCalledWith(-12345, "SIGKILL");
    expect(child.kill).not.toHaveBeenCalled();
  });

  it("falls back to child.kill when process-group termination fails", () => {
    const child = fakeChild();
    const killProcessGroup = vi.fn(() => {
      throw new Error("Process group unavailable");
    });

    const controller = createShutdownController({
      getActiveChild: () => child,
      killProcessGroup,
      log: vi.fn(),
      error: vi.fn()
    });

    controller.handleSignal("SIGINT");
    controller.handleSignal("SIGTERM");

    expect(child.kill).toHaveBeenCalledWith("SIGKILL");
  });


  it("falls back to child.kill when the child PID is not available yet", () => {
    const child = fakeChild(null);
    const killProcessGroup = vi.fn();

    const controller = createShutdownController({
      getActiveChild: () => child,
      killProcessGroup,
      log: vi.fn(),
      error: vi.fn()
    });

    controller.handleSignal("SIGINT");
    controller.handleSignal("SIGTERM");

    expect(child.kill).toHaveBeenCalledWith("SIGKILL");
    expect(killProcessGroup).not.toHaveBeenCalled();
  });

  it("does not throw if a second signal arrives without an active child", () => {
    const controller = createShutdownController({
      getActiveChild: () => undefined,
      killProcessGroup: vi.fn(),
      log: vi.fn(),
      error: vi.fn()
    });

    controller.handleSignal("SIGINT");
    expect(() => controller.handleSignal("SIGTERM")).not.toThrow();
    expect(controller.isStopping()).toBe(true);
  });
});
