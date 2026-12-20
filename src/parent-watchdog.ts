import { isProcessAlive } from "./runner-lock.js";

export const RUNNER_PID_ENV = "NIGHTWATCH_RUNNER_PID";

export interface ParentWatchdogOptions {
  env?: NodeJS.ProcessEnv;
  intervalMs?: number;
  isAlive?: (pid: number) => boolean;
  terminate?: () => void;
}

function terminateOwnProcessGroup(): void {
  try {
    // The runner starts each cycle as its own process group leader, so this
    // also signals descendants that stayed in the group.
    process.kill(-process.pid, "SIGTERM");
  } catch {
    // Not a group leader (for example started by hand): fall through.
  }

  process.exit(1);
}

/**
 * Lets a workflow child notice that the continuous runner that started it has
 * died (crash, SIGKILL, closed terminal) and stop instead of running on as an
 * orphan. Does nothing unless the runner set NIGHTWATCH_RUNNER_PID. Any doubt
 * about the runner's state (an unexpected error while checking) keeps the
 * child running; it only terminates when the runner is confirmed gone.
 *
 * Limits: checked every few seconds; descendants that left the process group
 * are not signalled; a reused PID looks like a live runner.
 */
export function startParentWatchdog(
  options: ParentWatchdogOptions = {}
): ReturnType<typeof setInterval> | undefined {
  const env = options.env ?? process.env;
  const raw = env[RUNNER_PID_ENV];

  if (raw === undefined) {
    return undefined;
  }

  const runnerPid = Number(raw);

  if (!Number.isInteger(runnerPid) || runnerPid <= 1) {
    throw new Error(`${RUNNER_PID_ENV} must be a process ID greater than 1.`);
  }

  const isAlive = options.isAlive ?? ((pid: number) => isProcessAlive(pid));
  const terminate = options.terminate ?? terminateOwnProcessGroup;

  const timer = setInterval(() => {
    let alive = true;

    try {
      alive = isAlive(runnerPid);
    } catch {
      return;
    }

    if (!alive) {
      clearInterval(timer);
      console.error(
        `Continuous runner (PID ${runnerPid}) is gone; stopping this workflow.`
      );
      terminate();
    }
  }, options.intervalMs ?? 5000);

  timer.unref();

  return timer;
}
