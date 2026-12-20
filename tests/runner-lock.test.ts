import { describe, expect, it } from "vitest";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  acquireRunnerLock,
  releaseRunnerLock,
  isProcessAlive
} from "../src/runner-lock.js";

describe("runner lock module", () => {
  async function temp(test: (dir: string) => Promise<void>) {
    const dir = await mkdtemp(path.join(os.tmpdir(), "nightwatch-lock-"));
    try {
      await test(dir);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  it("acquires and releases its own lock", async () => temp(async (dir) => {
    const lock = await acquireRunnerLock(dir, "session-one", 50001);
    const owner = JSON.parse(await readFile(lock.ownerPath, "utf8"));

    expect(owner.pid).toBe(50001);
    expect(owner.sessionId).toBe("session-one");
    expect(await releaseRunnerLock(lock, 50001)).toBe(true);
  }));

  it("rejects a lock owned by a live process", async () => temp(async (dir) => {
    const lockDir = path.join(dir, ".runner-lock");
    await mkdir(lockDir);
    await writeFile(
      path.join(lockDir, "owner.json"),
      JSON.stringify({ pid: 50002, sessionId: "live-session" })
    );

    await expect(
      acquireRunnerLock(dir, "new-session", 50003, () => true)
    ).rejects.toThrow("live process");

    expect(await readFile(path.join(lockDir, "owner.json"), "utf8")).toContain("50002");
  }));

  it("refuses automatic recovery of a stale lock", async () => temp(async (dir) => {
    const lockDir = path.join(dir, ".runner-lock");
    const ownerPath = path.join(lockDir, "owner.json");

    await mkdir(lockDir);
    await writeFile(
      ownerPath,
      JSON.stringify({ pid: 50004, sessionId: "dead-session" })
    );

    await expect(
      acquireRunnerLock(dir, "replacement-session", 50005, () => false)
    ).rejects.toThrow("Stale runner lock detected");

    const owner = JSON.parse(await readFile(ownerPath, "utf8"));
    expect(owner.sessionId).toBe("dead-session");
  }));

  it("does not release another owner's lock", async () => temp(async (dir) => {
    const lock = await acquireRunnerLock(dir, "my-session", 50006);

    expect(await releaseRunnerLock(lock, 50007)).toBe(false);
    expect(await readFile(lock.ownerPath, "utf8")).toContain("my-session");

    await releaseRunnerLock(lock, 50006);
  }));

  it("detects live and dead processes", () => {
    expect(isProcessAlive(50008, () => {})).toBe(true);
    expect(isProcessAlive(50009, () => {
      const error = new Error("missing") as NodeJS.ErrnoException;
      error.code = "ESRCH";
      throw error;
    })).toBe(false);
  });
});
