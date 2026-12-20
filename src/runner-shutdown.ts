import type { ChildProcess } from "node:child_process";

interface ShutdownOptions {
  getActiveChild: () => ChildProcess | undefined;
  killProcessGroup?: (pid: number, signal: NodeJS.Signals) => void;
  log?: (...args: unknown[]) => void;
  error?: (...args: unknown[]) => void;
}

export function createShutdownController(options: ShutdownOptions) {
  let stopping = false;
  let signalCount = 0;

  const killGroup =
    options.killProcessGroup ??
    ((pid, signal) => process.kill(pid, signal));

  const log = options.log ?? console.log;
  const error = options.error ?? console.error;

  function handleSignal(signal: NodeJS.Signals): void {
    signalCount++;

    if (signalCount === 1) {
      stopping = true;
      log(`\nShutdown requested: ${signal}`);
      log("Waiting for the active workflow to finish safely.");
      return;
    }

    error("Second shutdown signal: terminating child process group.");

    const child = options.getActiveChild();

    if (!child) return;

    // A child may exist before its spawn event provides a PID.
    // Fall back to ChildProcess.kill in that startup window.
    if (!child.pid) {
      child.kill("SIGKILL");
      return;
    }

    try {
      killGroup(-child.pid, "SIGKILL");
    } catch {
      child.kill("SIGKILL");
    }
  }

  return {
    handleSignal,
    isStopping: () => stopping,
    getSignalCount: () => signalCount
  };
}
