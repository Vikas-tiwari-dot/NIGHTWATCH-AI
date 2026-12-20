import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Local real-process check (no network, no workflow): when the "runner" is
 * SIGKILLed, a watchdog-equipped child and a grandchild in its process group
 * must both disappear.
 */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }

  try {
    // A zombie (dead but unreaped) must not count as alive.
    return !/^\d+ \(.*\) Z/.test(readFileSync(`/proc/${pid}/stat`, "utf8"));
  } catch {
    return true;
  }
}

async function waitFor(condition: () => boolean, timeoutMs: number): Promise<boolean> {
  const end = Date.now() + timeoutMs;

  while (Date.now() < end) {
    if (condition()) return true;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }

  return condition();
}

describe.skipIf(process.platform === "win32")("parent watchdog with real processes", () => {
  it("stops the workflow child and its process group after the runner is killed", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "nightwatch-watchdog-"));
    const script = path.join(directory, "child.mjs");
    const idle = ["-e", "setInterval(() => {}, 1000)"];
    const runner = spawn(process.execPath, idle, { stdio: "ignore" });
    let child: ReturnType<typeof spawn> | undefined;
    let grandchildPid = 0;

    try {
      await writeFile(
        script,
        `import { spawn } from "node:child_process";
import { startParentWatchdog } from ${JSON.stringify(path.resolve("src/parent-watchdog.ts"))};
const grand = spawn(process.execPath, ${JSON.stringify(idle)}, { stdio: "ignore" });
console.log(JSON.stringify({ grand: grand.pid }));
startParentWatchdog({ intervalMs: 100 });
setInterval(() => {}, 1000);
`
      );

      child = spawn(process.execPath, ["--import", "tsx", script], {
        detached: true,
        stdio: ["ignore", "pipe", "inherit"],
        env: { ...process.env, NIGHTWATCH_RUNNER_PID: String(runner.pid) }
      });

      const line = await new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("child did not start")), 15_000);
        child!.stdout!.once("data", (chunk) => {
          clearTimeout(timer);
          resolve(String(chunk));
        });
      });

      grandchildPid = JSON.parse(line).grand;
      const childPid = child.pid!;

      expect(alive(childPid)).toBe(true);
      expect(alive(grandchildPid)).toBe(true);

      process.kill(runner.pid!, "SIGKILL");

      const gone = await waitFor(() => !alive(childPid) && !alive(grandchildPid), 10_000);

      expect(gone).toBe(true);
    } finally {
      for (const pid of [child?.pid ? -child.pid : 0, grandchildPid, runner.pid ?? 0]) {
        if (pid) {
          try { process.kill(pid, "SIGKILL"); } catch { /* already gone */ }
        }
      }

      await rm(directory, { recursive: true, force: true });
    }
  }, 30_000);
});
