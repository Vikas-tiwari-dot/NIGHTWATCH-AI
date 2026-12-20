import { describe, expect, it } from "vitest";
import {
  DEFAULT_MAX_CYCLES,
  SIX_HOURS_MS,
  assertContinuousOptIn,
  buildCycleSpawnOptions,
  resolveContinuousConfig
} from "../src/continuous-runner-guard.js";
import { isNonInteractive } from "../src/exit-codes.js";

describe("continuous runner opt-in guard", () => {
  it("rejects when the confirmation variable is missing", () => {
    expect(() => assertContinuousOptIn(undefined)).toThrow(
      "Continuous runner disabled"
    );
  });

  it("rejects values other than the exact confirmation", () => {
    for (const value of ["", "yes", "true", "1", "NO"]) {
      expect(() => assertContinuousOptIn(value)).toThrow(
        "Continuous runner disabled"
      );
    }
  });

  it("accepts only the exact YES confirmation", () => {
    expect(() => assertContinuousOptIn("YES")).not.toThrow();
  });
});

describe("continuous runner configuration", () => {
  it("defaults to six hours, 12 cycles, 5 s delay and a 20-minute cycle timeout", () => {
    expect(resolveContinuousConfig({})).toEqual({
      durationMs: SIX_HOURS_MS,
      cycleDelayMs: 5000,
      maxCycles: DEFAULT_MAX_CYCLES,
      cycleTimeoutMs: 20 * 60 * 1000
    });
    expect(SIX_HOURS_MS).toBe(21_600_000);
    expect(DEFAULT_MAX_CYCLES).toBe(12);
  });

  it("accepts explicit overrides", () => {
    expect(
      resolveContinuousConfig({
        NIGHTWATCH_DURATION_MS: "60000",
        NIGHTWATCH_CYCLE_DELAY_MS: "0",
        NIGHTWATCH_MAX_CYCLES: "3",
        NIGHTWATCH_CYCLE_TIMEOUT_MS: "30000"
      })
    ).toEqual({
      durationMs: 60000,
      cycleDelayMs: 0,
      maxCycles: 3,
      cycleTimeoutMs: 30000
    });
  });

  it.each([
    ["NIGHTWATCH_DURATION_MS", "0", /DURATION_MS must be positive/],
    ["NIGHTWATCH_DURATION_MS", "abc", /DURATION_MS must be positive/],
    ["NIGHTWATCH_CYCLE_DELAY_MS", "-1", /CYCLE_DELAY_MS must be non-negative/],
    ["NIGHTWATCH_MAX_CYCLES", "0", /MAX_CYCLES must be a positive integer/],
    ["NIGHTWATCH_MAX_CYCLES", "1.5", /MAX_CYCLES must be a positive integer/],
    ["NIGHTWATCH_MAX_CYCLES", "", /MAX_CYCLES must be a positive integer/],
    ["NIGHTWATCH_CYCLE_TIMEOUT_MS", "0", /CYCLE_TIMEOUT_MS must be positive/],
    ["NIGHTWATCH_DURATION_MS", "2147483648", /at most 2147483647/],
    ["NIGHTWATCH_CYCLE_TIMEOUT_MS", "2147483648", /at most 2147483647/]
  ])("rejects %s=%j", (name, value, message) => {
    expect(() => resolveContinuousConfig({ [name]: value })).toThrow(message);
  });
});

describe("non-interactive flag", () => {
  it("is on only for the exact value 1", () => {
    expect(isNonInteractive({ NIGHTWATCH_NON_INTERACTIVE: "1" })).toBe(true);
    for (const value of [undefined, "", "0", "true", "yes"]) {
      expect(isNonInteractive({ NIGHTWATCH_NON_INTERACTIVE: value })).toBe(false);
    }
  });
});

describe("workflow cycle spawn options", () => {
  it("isolates the child: own process group, no shared stdin, non-interactive flag, per-cycle checkpoint", () => {
    const options = buildCycleSpawnOptions("runs/continuous/s/cycle-001.json", {
      GROQ_API_KEY: "kept",
      NIGHTWATCH_NON_INTERACTIVE: "0"
    });

    expect(options.detached).toBe(true);
    expect(options.stdio).toEqual(["ignore", "inherit", "inherit"]);
    expect(options.env).toMatchObject({
      GROQ_API_KEY: "kept",
      NIGHTWATCH_CHECKPOINT_PATH: "runs/continuous/s/cycle-001.json",
      NIGHTWATCH_NON_INTERACTIVE: "1",
      NIGHTWATCH_RUNNER_PID: String(process.pid)
    });
  });
});

describe("timer limits", () => {
  it("accepts the largest value Node timers can represent", () => {
    expect(
      resolveContinuousConfig({
        NIGHTWATCH_DURATION_MS: "2147483647",
        NIGHTWATCH_CYCLE_TIMEOUT_MS: "2147483647"
      })
    ).toMatchObject({ durationMs: 2147483647, cycleTimeoutMs: 2147483647 });
  });
});
