import { describe, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { runContinuous } from "../src/continuous-runner-core.js";

describe("continuous runner core", () => {
  async function temp(test: (dir: string) => Promise<void>) {
    const dir = await mkdtemp(path.join(os.tmpdir(), "nightwatch-"));
    try { await test(dir); }
    finally { await rm(dir, { recursive: true, force: true }); }
  }

  it("completes a cycle and writes summary", async () => temp(async (dir) => {
    let time = 0;
    const runCycle = vi.fn().mockResolvedValue(0);
    const result = await runContinuous({
      durationMs: 10, cycleDelayMs: 5, sessionDir: dir,
      runCycle, shouldStop: () => false, now: () => time,
      sleep: async () => { time = 10; }
    });
    expect(result.completedCycles).toBe(1);
    expect(result.failedCycles).toBe(0);
    expect(runCycle).toHaveBeenCalledOnce();
    const saved = JSON.parse(await readFile(path.join(dir, "summary.json"), "utf8"));
    expect(saved.completedCycles).toBe(1);
  }));

  it("stops on a failed cycle", async () => temp(async (dir) => {
    const runCycle = vi.fn().mockResolvedValue(1);
    const result = await runContinuous({
      durationMs: 100, cycleDelayMs: 0, sessionDir: dir,
      runCycle, shouldStop: () => false, now: () => 0
    });
    expect(result.failedCycles).toBe(1);
    expect(result.stopReason).toBe("cycle_failed");
    expect(runCycle).toHaveBeenCalledOnce();
  }));

  it("counts a successfully completed cycle during shutdown", async () => temp(async (dir) => {
    let stopping = false;

    const result = await runContinuous({
      durationMs: 100,
      cycleDelayMs: 0,
      sessionDir: dir,
      runCycle: async () => {
        stopping = true;
        return 0;
      },
      shouldStop: () => stopping,
      now: () => 0
    });

    expect(result.completedCycles).toBe(1);
    expect(result.failedCycles).toBe(0);
    expect(result.stopReason).toBe("shutdown_requested");
  }));

  it("records a forcibly interrupted cycle as failed", async () => temp(async (dir) => {
    let stopping = false;

    const result = await runContinuous({
      durationMs: 100,
      cycleDelayMs: 0,
      sessionDir: dir,
      runCycle: async () => {
        stopping = true;
        return 1;
      },
      shouldStop: () => stopping,
      now: () => 0
    });

    expect(result.completedCycles).toBe(0);
    expect(result.failedCycles).toBe(1);
    expect(result.stopReason).toBe("shutdown_after_interruption");
  }));

  it("records thrown errors", async () => temp(async (dir) => {
    const result = await runContinuous({
      durationMs: 100, cycleDelayMs: 0, sessionDir: dir,
      runCycle: async () => { throw new Error("simulated crash"); },
      shouldStop: () => false, now: () => 0
    });
    expect(result.failedCycles).toBe(1);
    expect(result.failure).toBe("simulated crash");
  }));

  it("stops after the configured maximum number of cycles", async () => temp(async (dir) => {
    const runCycle = vi.fn().mockResolvedValue(0);

    const result = await runContinuous({
      durationMs: 100,
      cycleDelayMs: 0,
      maxCycles: 2,
      sessionDir: dir,
      runCycle,
      shouldStop: () => false,
      now: () => 0,
      sleep: async () => {}
    });

    expect(result.cyclesStarted).toBe(2);
    expect(result.completedCycles).toBe(2);
    expect(result.failedCycles).toBe(0);
    expect(result.stopReason).toBe("max_cycles_reached");
    expect(runCycle).toHaveBeenCalledTimes(2);
  }));

  it("rejects an invalid maximum cycle count", async () => temp(async (dir) => {
    await expect(runContinuous({
      durationMs: 100,
      cycleDelayMs: 0,
      maxCycles: 0,
      sessionDir: dir,
      runCycle: vi.fn().mockResolvedValue(0),
      shouldStop: () => false,
      now: () => 0
    })).rejects.toThrow("Maximum cycles must be a positive integer.");
  }));


  it("throws when the summary cannot be written", async () => temp(async (dir) => {
    await mkdir(path.join(dir, "summary.json"));

    await expect(runContinuous({
      durationMs: 100,
      cycleDelayMs: 0,
      maxCycles: 1,
      sessionDir: dir,
      runCycle: vi.fn().mockResolvedValue(0),
      shouldStop: () => false,
      now: () => 0
    })).rejects.toThrow();
  }));

});
