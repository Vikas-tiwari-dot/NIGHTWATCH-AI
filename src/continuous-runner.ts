import { spawn, type ChildProcess } from "node:child_process";
import { pathToFileURL } from "node:url";
import path from "node:path";
import { runContinuous } from "./continuous-runner-core.js";
import { assertContinuousOptIn } from "./continuous-runner-guard.js";
import { createShutdownController } from "./runner-shutdown.js";
import { waitForChild } from "./run-child-with-timeout.js";
import {
  acquireRunnerLock,
  releaseRunnerLock,
  type RunnerLock
} from "./runner-lock.js";

const SIX_HOURS_MS = 6 * 60 * 60 * 1000;

const durationMs = Number(
  process.env.NIGHTWATCH_DURATION_MS ?? SIX_HOURS_MS
);
const cycleDelayMs = Number(
  process.env.NIGHTWATCH_CYCLE_DELAY_MS ?? 5000
);
const maxCycles = process.env.NIGHTWATCH_MAX_CYCLES === undefined
  ? undefined
  : Number(process.env.NIGHTWATCH_MAX_CYCLES);
const cycleTimeoutMs = Number(
  process.env.NIGHTWATCH_CYCLE_TIMEOUT_MS ?? 20 * 60 * 1000
);

let activeChild: ChildProcess | undefined;

const shutdown = createShutdownController({
  getActiveChild: () => activeChild
});

const sessionId = new Date().toISOString().replace(/[:.]/g, "-");
const baseDir = path.join("runs", "continuous");
const sessionDir = path.join(baseDir, sessionId);
let runnerLock: RunnerLock | undefined;

async function acquireLock(): Promise<void> {
  runnerLock = await acquireRunnerLock(baseDir, sessionId);
}

function stop(signal: NodeJS.Signals) {
  shutdown.handleSignal(signal);
}

function onSigint() {
  stop("SIGINT");
}

function onSigterm() {
  stop("SIGTERM");
}

function runCycle(checkpointPath: string, remainingMs: number): Promise<number> {
  const child = spawn(
    process.execPath,
    ["--import", "tsx", "src/index.ts"],
    {
      stdio: "inherit",
      detached: true,
      env: {
        ...process.env,
        NIGHTWATCH_CHECKPOINT_PATH: checkpointPath
      }
    }
  );

  activeChild = child;

  // Only a confirmed close event proves the direct child has exited.
  // An error event alone must never clear the active-child reference.
  child.once("close", () => {
    if (activeChild === child) {
      activeChild = undefined;
    }
  });

  return waitForChild(child, Math.min(cycleTimeoutMs, remainingMs));
}

async function releaseLock(): Promise<void> {
  if (!runnerLock) return;

  if (activeChild) {
    console.error(
      "Runner lock retained: child exit has not been confirmed. " +
      "Inspect the process before restarting."
    );
    return;
  }

  try {
    await releaseRunnerLock(runnerLock);
  } catch (error) {
    console.error("Could not safely release runner lock:", error);
  }
}

async function main() {
  assertContinuousOptIn(process.env.NIGHTWATCH_CONFIRM_CONTINUOUS);

  if (!Number.isFinite(durationMs) || durationMs <= 0) {
    throw new Error("NIGHTWATCH_DURATION_MS must be positive.");
  }

  if (!Number.isFinite(cycleDelayMs) || cycleDelayMs < 0) {
    throw new Error("NIGHTWATCH_CYCLE_DELAY_MS must be non-negative.");
  }
  if (maxCycles !== undefined && (!Number.isInteger(maxCycles) || maxCycles <= 0)) {
    throw new Error("NIGHTWATCH_MAX_CYCLES must be a positive integer.");
  }
  if (!Number.isFinite(cycleTimeoutMs) || cycleTimeoutMs <= 0) {
    throw new Error("NIGHTWATCH_CYCLE_TIMEOUT_MS must be positive.");
  }

  await acquireLock();

  try {
    process.on("SIGINT", onSigint);
    process.on("SIGTERM", onSigterm);

    console.log("\nNIGHTWATCH CONTINUOUS RUNNER");
    console.log("Session:", sessionId);
    console.log("Duration hours:", durationMs / 3_600_000);
    console.log("Maximum cycles:", maxCycles ?? "unlimited");
    console.log("Cycle timeout minutes:", cycleTimeoutMs / 60000);
    console.log("Checkpoint directory:", sessionDir);
    console.log("Automatic patch application: DISABLED");

    const summary = await runContinuous({
      durationMs,
      cycleDelayMs,
      maxCycles,
      sessionDir,
      runCycle,
      shouldStop: shutdown.isStopping
    });

    console.log("\nCONTINUOUS RUN SUMMARY");
    console.log(JSON.stringify(summary, null, 2));

    if (summary.failedCycles > 0) {
      process.exitCode = 1;
    }
  } finally {
    process.off("SIGINT", onSigint);
    process.off("SIGTERM", onSigterm);
    await releaseLock();
  }
}

if (
  process.argv[1] &&
  pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url
) {
  main().catch((error) => {
    console.error("Continuous runner failed:", error);
    process.exitCode = 1;
  });
}
