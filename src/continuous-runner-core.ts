import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  CYCLE_TIMEOUT_EXIT_CODE,
  EXIT_BLOCKED_PENDING_REVIEW
} from "./exit-codes.js";

export interface ContinuousRunnerOptions {
  durationMs: number;
  cycleDelayMs: number;
  maxCycles?: number;
  sessionDir: string;
  runCycle: (checkpointPath: string, remainingMs: number) => Promise<number>;
  shouldStop: () => boolean;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

/** Sleeps in short slices so a shutdown request ends the wait promptly. */
export async function sleepUnlessStopped(
  ms: number,
  shouldStop: () => boolean,
  stepMs = 1000
): Promise<void> {
  let remaining = ms;

  while (remaining > 0 && !shouldStop()) {
    const slice = Math.min(stepMs, remaining);

    await new Promise<void>((resolve) => setTimeout(resolve, slice));
    remaining -= slice;
  }
}

export async function runContinuous(options: ContinuousRunnerOptions) {
  const {
    durationMs,
    cycleDelayMs,
    maxCycles,
    sessionDir,
    runCycle,
    shouldStop,
    now = Date.now,
    sleep = (ms) => sleepUnlessStopped(ms, shouldStop)
  } = options;

  if (!Number.isFinite(durationMs) || durationMs <= 0) {
    throw new Error("Duration must be positive.");
  }

  if (!Number.isFinite(cycleDelayMs) || cycleDelayMs < 0) {
    throw new Error("Cycle delay must be non-negative.");
  }
  if (maxCycles !== undefined && (!Number.isInteger(maxCycles) || maxCycles <= 0)) {
    throw new Error("Maximum cycles must be a positive integer.");
  }

  await mkdir(sessionDir, { recursive: true });

  const startedAt = new Date(now()).toISOString();
  const deadline = now() + durationMs;

  let cyclesStarted = 0;
  let completedCycles = 0;
  let failedCycles = 0;
  let blockedCycles = 0;
  let deadlineInterruptedCycles = 0;
  let stopReason = "duration_reached";
  let failure: string | null = null;

  while (!shouldStop() && now() < deadline && (maxCycles === undefined || cyclesStarted < maxCycles)) {
    cyclesStarted++;

    const checkpointPath = path.join(
      sessionDir,
      `cycle-${String(cyclesStarted).padStart(3, "0")}.json`
    );

    try {
      const remainingMs = deadline - now();

      if (remainingMs <= 0) {
        cyclesStarted--;
        break;
      }

      const exitCode = await runCycle(checkpointPath, remainingMs);

      // A cycle stopped by the runner's own timeout exactly because the total
      // deadline was reached is the intended end of the run, not a failure.
      if (
        exitCode === CYCLE_TIMEOUT_EXIT_CODE &&
        !shouldStop() &&
        now() >= deadline
      ) {
        deadlineInterruptedCycles++;
        failure = `Cycle ${cyclesStarted} was stopped at the run deadline`;
        stopReason = "duration_reached";
        break;
      }

      if (exitCode !== 0 && exitCode !== EXIT_BLOCKED_PENDING_REVIEW) {
        failedCycles++;
        failure = `Cycle ${cyclesStarted} exited with code ${exitCode}`;
        stopReason = shouldStop()
          ? "shutdown_after_interruption"
          : now() >= deadline
            ? "duration_reached"
            : "cycle_failed";
        break;
      }

      // A zero exit, or the blocked-pending-review exit, means the cycle
      // really completed, even if shutdown was requested while it ran.
      completedCycles++;

      if (exitCode === EXIT_BLOCKED_PENDING_REVIEW) {
        blockedCycles++;
      }

      if (shouldStop()) {
        stopReason = "shutdown_requested";
        break;
      }
    } catch (error) {
      failedCycles++;
      failure = error instanceof Error ? error.message : String(error);
      stopReason = shouldStop()
        ? "shutdown_after_error"
        : "cycle_failed";
      break;
    }

    if (!shouldStop() && now() < deadline) {
      // Never wait past the total deadline.
      await sleep(Math.min(cycleDelayMs, Math.max(0, deadline - now())));
    }
  }

  if (shouldStop() && stopReason === "duration_reached") {
    stopReason = "shutdown_requested";
  } else if (maxCycles !== undefined && cyclesStarted >= maxCycles && stopReason === "duration_reached") {
    stopReason = "max_cycles_reached";
  }

  const summary = {
    startedAt,
    finishedAt: new Date(now()).toISOString(),
    durationMs,
    cyclesStarted,
    completedCycles,
    failedCycles,
    blockedCycles,
    deadlineInterruptedCycles,
    stopReason,
    failure
  };

  await writeFile(
    path.join(sessionDir, "summary.json"),
    JSON.stringify(summary, null, 2),
    "utf8"
  );

  return summary;
}
