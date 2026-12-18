import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { collectSourceFiles } from "../src/services/source-collector.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))
  );
});

async function createTempDir() {
  const dir = await mkdtemp(join(tmpdir(), "nightwatch-test-"));
  tempDirs.push(dir);
  return dir;
}

describe("collectSourceFiles", () => {
  it("collects TypeScript files recursively", async () => {
    const root = await createTempDir();
    await mkdir(join(root, "nested"));

    await writeFile(join(root, "main.ts"), "const main = true;");
    await writeFile(join(root, "nested", "helper.ts"), "const helper = true;");

    const result = await collectSourceFiles(root);

    expect(result).toContain("main.ts");
    expect(result).toContain("const main = true;");
    expect(result).toContain("nested/helper.ts");
    expect(result).toContain("const helper = true;");
  });

  it("ignores non-TypeScript files", async () => {
    const root = await createTempDir();

    await writeFile(join(root, "main.ts"), "const main = true;");
    await writeFile(join(root, "notes.txt"), "ignore this");
    await writeFile(join(root, "config.json"), "{}");

    const result = await collectSourceFiles(root);

    expect(result).toContain("main.ts");
    expect(result).not.toContain("notes.txt");
    expect(result).not.toContain("config.json");
  });

  it("returns an empty string for an empty directory", async () => {
    const root = await createTempDir();

    const result = await collectSourceFiles(root);

    expect(result).toBe("");
  });
});
