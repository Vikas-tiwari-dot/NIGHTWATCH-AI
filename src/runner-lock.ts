import {
  mkdir,
  readFile,
  unlink,
  rmdir,
  writeFile
} from "node:fs/promises";
import path from "node:path";

interface LockOwner {
  pid: number;
  startedAt: string;
  sessionId: string;
}

export interface RunnerLock {
  lockDir: string;
  ownerPath: string;
  sessionId: string;
}

export function isProcessAlive(
  pid: number,
  check: (pid: number, signal: 0) => void = process.kill
): boolean {
  try {
    check(pid, 0);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ESRCH") return false;
    if (code === "EPERM") return true;
    throw error;
  }
}

export async function acquireRunnerLock(
  baseDir: string,
  sessionId: string,
  pid = process.pid,
  checkProcess = isProcessAlive
): Promise<RunnerLock> {
  const lockDir = path.join(baseDir, ".runner-lock");
  const ownerPath = path.join(lockDir, "owner.json");

  await mkdir(baseDir, { recursive: true });

  try {
    await mkdir(lockDir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
      throw error;
    }

    let owner: LockOwner;

    try {
      owner = JSON.parse(await readFile(ownerPath, "utf8"));
    } catch {
      throw new Error(
        `Runner lock exists but owner data is missing or invalid: ${lockDir}. ` +
        "Inspect it manually; refusing automatic cleanup."
      );
    }

    if (
      !Number.isInteger(owner.pid) ||
      owner.pid <= 1 ||
      typeof owner.sessionId !== "string" ||
      owner.sessionId.length === 0
    ) {
      throw new Error("Invalid runner lock owner. Manual inspection required.");
    }

    if (!checkProcess(owner.pid)) {
      throw new Error(
        `Stale runner lock detected (PID ${owner.pid}, ` +
        `session ${owner.sessionId}). Verify the process is stopped, ` +
        `then remove ${lockDir} manually. Automatic recovery is disabled.`
      );
    }

    throw new Error(
      `Runner lock belongs to a live process (PID ${owner.pid}, ` +
      `session ${owner.sessionId}). Refusing a second runner.`
    );
  }

  try {
    await writeFile(
      ownerPath,
      JSON.stringify({
        pid,
        startedAt: new Date().toISOString(),
        sessionId
      }, null, 2),
      "utf8"
    );
  } catch (error) {
    try {
      await unlink(ownerPath);
    } catch {}
    try {
      await rmdir(lockDir);
    } catch {}
    throw error;
  }

  return { lockDir, ownerPath, sessionId };
}

export async function releaseRunnerLock(
  lock: RunnerLock,
  pid = process.pid
): Promise<boolean> {
  try {
    const owner: LockOwner = JSON.parse(
      await readFile(lock.ownerPath, "utf8")
    );

    if (owner.pid !== pid || owner.sessionId !== lock.sessionId) {
      return false;
    }

    await unlink(lock.ownerPath);
    await rmdir(lock.lockDir);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return false;
    }
    throw error;
  }
}
