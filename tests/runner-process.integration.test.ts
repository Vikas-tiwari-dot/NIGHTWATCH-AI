import { describe, expect, it } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

function delay(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForFile(file: string, timeoutMs = 5000): Promise<number> {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    try {
      return Number(await readFile(file, "utf8"));
    } catch {
      await delay(25);
    }
  }

  throw new Error("Grandchild PID file was not created.");
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

async function waitUntilDead(pid: number, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    if (!isAlive(pid)) return;
    await delay(50);
  }

  throw new Error(`Process ${pid} did not exit in time.`);
}

describe("runner process-group integration", () => {
  it("kills a detached parent and its grandchild after SIGTERM grace", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "nightwatch-process-"));
    const pidFile = path.join(dir, "grandchild.pid");
    const readyFile = path.join(dir, "grandchild.ready");

    let child: ChildProcess | undefined;
    let grandchildPid: number | undefined;

    try {
      const grandchildScript = `
        const fs = require("node:fs");
        process.on("SIGTERM", () => {});
        fs.writeFileSync(process.env.READY_FILE, "ready");
        setInterval(() => {}, 1000);
      `;

      const parentScript = `
        const { spawn } = require("node:child_process");
        const fs = require("node:fs");

        process.on("SIGTERM", () => {});

        const grandchild = spawn(
          process.execPath,
          ["-e", ${JSON.stringify(grandchildScript)}],
          { stdio: "ignore", env: { ...process.env, READY_FILE: ${JSON.stringify(readyFile)} } }
        );

        fs.writeFileSync(process.env.PID_FILE, String(grandchild.pid));
        setInterval(() => {}, 1000);
      `;

      child = spawn(process.execPath, ["-e", parentScript], {
        detached: true,
        stdio: "ignore",
        env: { ...process.env, PID_FILE: pidFile }
      });

      await new Promise<void>((resolve, reject) => {
        child!.once("spawn", resolve);
        child!.once("error", reject);
      });

      expect(child.pid).toBeDefined();

      grandchildPid = await waitForFile(pidFile);
      await waitForFile(readyFile);

      expect(isAlive(child.pid!)).toBe(true);
      expect(isAlive(grandchildPid)).toBe(true);

      // Both processes intentionally ignore SIGTERM.
      process.kill(-child.pid!, "SIGTERM");
      await delay(200);

      expect(isAlive(child.pid!)).toBe(true);
      expect(isAlive(grandchildPid)).toBe(true);

      // Escalate to SIGKILL for the entire process group.
      process.kill(-child.pid!, "SIGKILL");

      await new Promise<void>((resolve, reject) => {
        child!.once("close", () => resolve());
        child!.once("error", reject);
      });

      await waitUntilDead(grandchildPid);
      expect(isAlive(child.pid!)).toBe(false);
      expect(isAlive(grandchildPid)).toBe(false);
    } finally {
      if (child?.pid) {
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {
          // Process group may already be gone.
        }
      }

      if (grandchildPid && isAlive(grandchildPid)) {
        try {
          process.kill(grandchildPid, "SIGKILL");
        } catch {
          // Best-effort cleanup.
        }
      }

      await rm(dir, { recursive: true, force: true });
    }
  });
});
