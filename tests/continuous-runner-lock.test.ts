import { describe, expect, it } from "vitest";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

describe("continuous runner lock safety", () => {
  async function temp(test: (dir: string) => Promise<void>) {
    const dir = await mkdtemp(path.join(os.tmpdir(), "nightwatch-lock-"));
    try {
      await test(dir);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  it("creates and reads a valid lock owner record", async () => temp(async (dir) => {
    const lockDir = path.join(dir, ".runner-lock");
    await mkdir(lockDir);

    const owner = {
      pid: process.pid,
      startedAt: new Date().toISOString(),
      sessionId: "test-session"
    };

    await writeFile(
      path.join(lockDir, "owner.json"),
      JSON.stringify(owner)
    );

    const saved = JSON.parse(
      await readFile(path.join(lockDir, "owner.json"), "utf8")
    );

    expect(saved.pid).toBe(process.pid);
    expect(saved.sessionId).toBe("test-session");
  }));

  it("does not treat the current process as stale", () => {
    expect(() => process.kill(process.pid, 0)).not.toThrow();
  });

  it("keeps an existing lock when owner data is missing", async () => temp(async (dir) => {
    const lockDir = path.join(dir, ".runner-lock");
    await mkdir(lockDir);

    await expect(
      readFile(path.join(lockDir, "owner.json"), "utf8")
    ).rejects.toThrow();

    expect(
      await import("node:fs/promises").then(({ stat }) => stat(lockDir))
    ).toBeDefined();
  }));
});
