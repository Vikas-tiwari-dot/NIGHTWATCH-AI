import type { SpawnOptions } from "node:child_process";
import { NON_INTERACTIVE_ENV } from "./exit-codes.js";
import { RUNNER_PID_ENV } from "./parent-watchdog.js";

export function assertContinuousOptIn(value: string | undefined): void {
  if (value !== "YES") {
    throw new Error(
      "Continuous runner disabled. Set NIGHTWATCH_CONFIRM_CONTINUOUS=YES " +
      "only when you explicitly intend to start it."
    );
  }
}

export const SIX_HOURS_MS = 6 * 60 * 60 * 1000;
export const DEFAULT_CYCLE_DELAY_MS = 5000;
export const DEFAULT_CYCLE_TIMEOUT_MS = 20 * 60 * 1000;
export const DEFAULT_MAX_CYCLES = 12;

/** Node clamps timers above this to 1 ms, which would kill every cycle at once. */
export const MAX_TIMER_MS = 2_147_483_647;

export interface ContinuousConfig {
  durationMs: number;
  cycleDelayMs: number;
  maxCycles: number;
  cycleTimeoutMs: number;
}

/** Parses and validates the runner's environment. Throws on any bad value. */
export function resolveContinuousConfig(
  env: NodeJS.ProcessEnv
): ContinuousConfig {
  const durationMs = Number(env.NIGHTWATCH_DURATION_MS ?? SIX_HOURS_MS);
  const cycleDelayMs = Number(
    env.NIGHTWATCH_CYCLE_DELAY_MS ?? DEFAULT_CYCLE_DELAY_MS
  );
  const maxCycles = Number(env.NIGHTWATCH_MAX_CYCLES ?? DEFAULT_MAX_CYCLES);
  const cycleTimeoutMs = Number(
    env.NIGHTWATCH_CYCLE_TIMEOUT_MS ?? DEFAULT_CYCLE_TIMEOUT_MS
  );

  if (!Number.isFinite(durationMs) || durationMs <= 0 || durationMs > MAX_TIMER_MS) {
    throw new Error(`NIGHTWATCH_DURATION_MS must be positive and at most ${MAX_TIMER_MS}.`);
  }

  if (!Number.isFinite(cycleDelayMs) || cycleDelayMs < 0) {
    throw new Error("NIGHTWATCH_CYCLE_DELAY_MS must be non-negative.");
  }

  if (!Number.isInteger(maxCycles) || maxCycles <= 0) {
    throw new Error("NIGHTWATCH_MAX_CYCLES must be a positive integer.");
  }

  if (!Number.isFinite(cycleTimeoutMs) || cycleTimeoutMs <= 0 || cycleTimeoutMs > MAX_TIMER_MS) {
    throw new Error(`NIGHTWATCH_CYCLE_TIMEOUT_MS must be positive and at most ${MAX_TIMER_MS}.`);
  }

  return { durationMs, cycleDelayMs, maxCycles, cycleTimeoutMs };
}

/**
 * Spawn options for one workflow cycle. The child gets its own process group
 * (so the whole group can be signalled), never shares stdin with the runner's
 * terminal, and is flagged non-interactive so it can never prompt for approval.
 */
export function buildCycleSpawnOptions(
  checkpointPath: string,
  baseEnv: NodeJS.ProcessEnv,
  runnerPid: number = process.pid
): SpawnOptions {
  return {
    stdio: ["ignore", "inherit", "inherit"],
    detached: true,
    env: {
      ...baseEnv,
      NIGHTWATCH_CHECKPOINT_PATH: checkpointPath,
      [NON_INTERACTIVE_ENV]: "1",
      [RUNNER_PID_ENV]: String(runnerPid)
    }
  };
}
