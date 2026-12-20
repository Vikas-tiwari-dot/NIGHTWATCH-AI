import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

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

export async function runContinuous(options: ContinuousRunnerOptions) {
  const {
    durationMs,
    cycleDelayMs,
    maxCycles,
    sessionDir,
    runCycle,
    shouldStop,
    now = Date.now,
    sleep = (ms) => new Promise<void>((resolve) => setTimeout(resolve, ms))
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

      if (exitCode !== 0) {
        failedCycles++;
        failure = `Cycle ${cyclesStarted} exited with code ${exitCode}`;
        stopReason = shouldStop()
          ? "shutdown_after_interruption"
          : now() >= deadline
            ? "duration_reached"
            : "cycle_failed";
        break;
      }

      // A zero exit means the cycle really completed, even if shutdown
      // was requested while it was running.
      completedCycles++;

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
      await sleep(cycleDelayMs);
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
