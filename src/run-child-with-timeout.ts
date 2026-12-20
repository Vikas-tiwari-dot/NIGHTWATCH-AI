import type { ChildProcess } from "node:child_process";

type KillGroup = (pid: number, signal: NodeJS.Signals) => void;

function signalChild(
  child: ChildProcess,
  signal: NodeJS.Signals,
  killGroup: KillGroup
): void {
  if (child.pid) {
    try {
      killGroup(-child.pid, signal);
      return;
    } catch {
      // Fall back to direct child signalling.
    }
  }

  if (!child.kill(signal)) {
    throw new Error(`Could not send ${signal} to workflow child.`);
  }
}

export function waitForChild(
  child: ChildProcess,
  timeoutMs: number,
  graceMs = 5000,
  killGroup: KillGroup = (pid, signal) => process.kill(pid, signal),
  killConfirmMs = 5000
): Promise<number> {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return Promise.reject(new Error("Child timeout must be positive."));
  }

  if (!Number.isFinite(graceMs) || graceMs < 0) {
    return Promise.reject(
      new Error("Termination grace period must be non-negative.")
    );
  }

  if (!Number.isFinite(killConfirmMs) || killConfirmMs <= 0) {
    return Promise.reject(
      new Error("Kill confirmation period must be positive.")
    );
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    let timedOut = false;

    let timeoutTimer: ReturnType<typeof setTimeout> | undefined;
    let killTimer: ReturnType<typeof setTimeout> | undefined;
    let confirmationTimer: ReturnType<typeof setTimeout> | undefined;

    const cleanup = () => {
      if (timeoutTimer) clearTimeout(timeoutTimer);
      if (killTimer) clearTimeout(killTimer);
      if (confirmationTimer) clearTimeout(confirmationTimer);

      child.removeListener("close", onClose);
      child.removeListener("error", onError);
    };

    const fail = (error: unknown) => {
      if (settled) return;

      settled = true;
      cleanup();

      reject(
        error instanceof Error ? error : new Error(String(error))
      );
    };

    const onClose = (
      code: number | null,
      signal: NodeJS.Signals | null
    ) => {
      if (settled) return;

      settled = true;
      cleanup();

      if (timedOut) {
        // The leader is gone, but descendants may remain in its process
        // group. Best-effort cleanup; ESRCH just means the group is empty.
        if (child.pid) {
          try {
            killGroup(-child.pid, "SIGKILL");
          } catch {
            // group already gone
          }
        }

        resolve(124);
      }
      else if (signal) resolve(1);
      else resolve(code ?? 1);
    };

    const onError = (error: Error) => fail(error);

    child.once("close", onClose);
    child.once("error", onError);

    timeoutTimer = setTimeout(() => {
      if (settled) return;

      timedOut = true;
      console.error(`Workflow cycle timed out after ${timeoutMs}ms.`);

      try {
        signalChild(child, "SIGTERM", killGroup);
      } catch (error) {
        fail(
          new Error(
            `Unable to terminate timed-out workflow child safely: ${
              error instanceof Error ? error.message : String(error)
            }`
          )
        );
        return;
      }

      killTimer = setTimeout(() => {
        if (settled) return;

        console.error(
          "Workflow child did not stop gracefully; sending SIGKILL."
        );

        try {
          signalChild(child, "SIGKILL", killGroup);
        } catch (error) {
          fail(
            new Error(
              `SIGKILL failed; workflow child state is unknown: ${
                error instanceof Error ? error.message : String(error)
              }`
            )
          );
          return;
        }

        confirmationTimer = setTimeout(() => {
          if (settled) return;

          fail(
            new Error(
              `Child termination unconfirmed ${killConfirmMs}ms after SIGKILL. ` +
              "Runner lock must be retained until the process is verified stopped."
            )
          );
        }, killConfirmMs);
      }, graceMs);
    }, timeoutMs);
  });
}
