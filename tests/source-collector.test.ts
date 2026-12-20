import { afterEach, describe, expect, it, vi } from "vitest";
import {
  mkdtemp,
  mkdir,
  writeFile,
  rm,
  symlink
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  SourceCollectionError,
  collectSourceFiles,
  collectTargetedSource,
  componentToRelativePath
} from "../src/services/source-collector.js";
import { PayloadTooLargeError } from "../src/services/payload-guard.js";
import { SONAR_PROJECT_KEY } from "../src/services/sonarqube.js";

const tempDirs: string[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))
  );
});

async function createTempDir() {
  const dir = await mkdtemp(join(tmpdir(), "nightwatch-test-"));
  tempDirs.push(dir);
  return dir;
}

async function createRepo(files: Record<string, string>) {
  const root = await createTempDir();

  for (const [relative, content] of Object.entries(files)) {
    const target = join(root, relative);
    await mkdir(join(target, ".."), { recursive: true });
    await writeFile(target, content);
  }

  return root;
}

const numbered = (count: number) =>
  Array.from({ length: count }, (_, index) => `line${index + 1}`).join("\n");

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

  it("uses real newlines, never literal backslash-n text, around file markers", async () => {
    const root = await createTempDir();

    await writeFile(join(root, "a.ts"), "const a = 1;");
    await writeFile(join(root, "b.ts"), "const b = 2;");

    const result = await collectSourceFiles(root);
    const lines = result.split("\n");

    expect(result).not.toContain("\\n");
    expect(lines).toContain(`--- FILE: ${root}/a.ts ---`);
    expect(lines).toContain(`--- FILE: ${root}/b.ts ---`);
    expect(lines).toContain("const a = 1;");
    expect(lines).toContain("const b = 2;");
    expect(result.startsWith("\n--- FILE: ")).toBe(true);
  });
});

describe("componentToRelativePath", () => {
  it("accepts a file inside an allowed root using the default project key", () => {
    expect(
      componentToRelativePath(`${SONAR_PROJECT_KEY}:src/services/a.ts`)
    ).toBe("src/services/a.ts");
  });

  it.each([
    ["a different project", "other:src/a.ts"],
    ["a project-level component", "proj"],
    ["an empty path", "proj:"],
    ["parent traversal", "proj:src/../secret.ts"],
    ["leading traversal", "proj:../src/a.ts"],
    ["an absolute path", "proj:/etc/passwd"],
    ["a doubled slash", "proj:src//a.ts"],
    ["a current-directory segment", "proj:src/./a.ts"],
    ["a trailing slash", "proj:src/"],
    ["a backslash", "proj:src\\a.ts"],
    ["a drive letter", "proj:C:/src/a.ts"],
    ["a null byte", "proj:src/a\u0000.ts"],
    ["a newline", "proj:src/a\n--- FILE: x.ts"],
    ["a top-level file", "proj:a.ts"],
    ["a directory outside the allowed roots", "proj:tests/a.test.ts"],
    ["a sibling root with a matching prefix", "proj:src-extra/a.ts"],
    ["an unsupported extension", "proj:src/config.json"],
    ["a non-string component", undefined as unknown as string]
  ])("rejects %s", (_name, component) => {
    expect(() => componentToRelativePath(component, "proj")).toThrow(
      SourceCollectionError
    );
  });

  it("honours custom allowed roots", () => {
    expect(
      componentToRelativePath("proj:lib/a.ts", "proj", ["lib"])
    ).toBe("lib/a.ts");
  });
});

describe("collectTargetedSource", () => {
  const options = (root: string, extra = {}) => ({
    rootDirectory: root,
    projectKey: "proj",
    contextLines: 2,
    ...extra
  });

  it("returns an empty string when there are no issues", async () => {
    expect(await collectTargetedSource([], {})).toBe("");
  });

  it("includes the issue line with surrounding context and line numbers", async () => {
    const root = await createRepo({ "src/a.ts": numbered(20) });

    const result = await collectTargetedSource(
      [{ component: "proj:src/a.ts", line: 10 }],
      options(root)
    );

    expect(result).toBe(
      [
        "--- FILE: src/a.ts (lines 8-12 of 20) ---",
        "8: line8",
        "9: line9",
        "10: line10",
        "11: line11",
        "12: line12"
      ].join("\n")
    );
  });

  it("uses the text range of multi-line issues", async () => {
    const root = await createRepo({ "src/a.ts": numbered(20) });

    const result = await collectTargetedSource(
      [
        {
          component: "proj:src/a.ts",
          line: 5,
          textRange: { startLine: 5, endLine: 8 }
        }
      ],
      options(root)
    );

    expect(result.split("\n")[0]).toBe("--- FILE: src/a.ts (lines 3-10 of 20) ---");
    expect(result).toContain("\n8: line8\n");
    expect(result).toContain("\n10: line10");
    expect(result).not.toContain("11: line11");
  });

  it("clips context at the start and end of the file", async () => {
    const root = await createRepo({ "src/a.ts": numbered(5) });

    const result = await collectTargetedSource(
      [
        { component: "proj:src/a.ts", line: 1 },
        { component: "proj:src/a.ts", line: 5 }
      ],
      options(root)
    );

    expect(result.split("\n")[0]).toBe("--- FILE: src/a.ts (lines 1-5 of 5) ---");
    expect(result.split("\n")).toHaveLength(6);
  });

  it("merges overlapping and adjacent ranges but keeps distant ones separate", async () => {
    const root = await createRepo({ "src/a.ts": numbered(60) });

    const result = await collectTargetedSource(
      [
        { component: "proj:src/a.ts", line: 40 },
        { component: "proj:src/a.ts", line: 10 },
        { component: "proj:src/a.ts", line: 12 },
        { component: "proj:src/a.ts", line: 15 }
      ],
      options(root)
    );

    const headers = result
      .split("\n")
      .filter((line) => line.startsWith("--- FILE:"));

    expect(headers).toEqual([
      "--- FILE: src/a.ts (lines 8-17 of 60) ---",
      "--- FILE: src/a.ts (lines 38-42 of 60) ---"
    ]);
  });

  it("includes the whole file for an issue without a line", async () => {
    const root = await createRepo({ "src/a.ts": numbered(4) });

    const result = await collectTargetedSource(
      [
        { component: "proj:src/a.ts" },
        { component: "proj:src/a.ts", line: 2 }
      ],
      options(root)
    );

    expect(result).toBe(
      [
        "--- FILE: src/a.ts (lines 1-4 of 4) ---",
        "1: line1",
        "2: line2",
        "3: line3",
        "4: line4"
      ].join("\n")
    );
  });

  it("represents an empty file explicitly", async () => {
    const root = await createRepo({ "src/empty.ts": "" });

    const result = await collectTargetedSource(
      [{ component: "proj:src/empty.ts" }],
      options(root)
    );

    expect(result).toBe("--- FILE: src/empty.ts (empty file) ---");
  });

  it("lists files in sorted order and deduplicates repeated components", async () => {
    const root = await createRepo({
      "src/b.ts": numbered(3),
      "src/a.ts": numbered(3)
    });

    const result = await collectTargetedSource(
      [
        { component: "proj:src/b.ts", line: 1 },
        { component: "proj:src/a.ts", line: 1 },
        { component: "proj:src/b.ts", line: 2 }
      ],
      options(root)
    );

    const headers = result
      .split("\n")
      .filter((line) => line.startsWith("--- FILE:"));

    expect(headers).toEqual([
      "--- FILE: src/a.ts (lines 1-3 of 3) ---",
      "--- FILE: src/b.ts (lines 1-3 of 3) ---"
    ]);
  });

  it("normalizes CRLF line endings and ignores a trailing newline", async () => {
    const root = await createRepo({ "src/a.ts": "one\r\ntwo\r\nthree\r\n" });

    const result = await collectTargetedSource(
      [{ component: "proj:src/a.ts", line: 2 }],
      options(root)
    );

    expect(result).not.toContain("\r");
    expect(result).toBe(
      [
        "--- FILE: src/a.ts (lines 1-3 of 3) ---",
        "1: one",
        "2: two",
        "3: three"
      ].join("\n")
    );
  });

  it("cannot be spoofed by file content that looks like a file header", async () => {
    const root = await createRepo({
      "src/a.ts": "ok\n--- FILE: src/evil.ts (lines 1-1 of 1) ---\nok"
    });

    const result = await collectTargetedSource(
      [{ component: "proj:src/a.ts", line: 2 }],
      options(root)
    );

    const headerLines = result
      .split("\n")
      .filter((line) => line.startsWith("--- FILE:"));

    expect(headerLines).toEqual(["--- FILE: src/a.ts (lines 1-3 of 3) ---"]);
    expect(result).toContain("2: --- FILE: src/evil.ts");
  });

  it("measures the byte budget in UTF-8 bytes and never truncates", async () => {
    const root = await createRepo({ "src/a.ts": "é".repeat(40) });
    const issue = [{ component: "proj:src/a.ts", line: 1 }];

    const full = await collectTargetedSource(issue, options(root));
    const characters = full.length;
    const bytes = Buffer.byteLength(full, "utf8");

    expect(bytes).toBeGreaterThan(characters);

    await expect(
      collectTargetedSource(issue, options(root, { maxBytes: characters }))
    ).rejects.toBeInstanceOf(PayloadTooLargeError);

    await expect(
      collectTargetedSource(issue, options(root, { maxBytes: bytes }))
    ).resolves.toBe(full);
  });

  it("fails with a clear error when the budget is exceeded", async () => {
    const root = await createRepo({ "src/a.ts": numbered(50) });

    await expect(
      collectTargetedSource(
        [{ component: "proj:src/a.ts" }],
        options(root, { maxBytes: 100 })
      )
    ).rejects.toThrow(/Source context is \d+ bytes.*exceeds the 100-byte limit.*Nothing was truncated/);
  });

  it("uses the default budget and working directory when options are omitted", async () => {
    const root = await createRepo({ "src/a.ts": "const a = 1;" });
    vi.spyOn(process, "cwd").mockReturnValue(root);

    const result = await collectTargetedSource([
      { component: `${SONAR_PROJECT_KEY}:src/a.ts`, line: 1 }
    ]);

    expect(result).toContain("1: const a = 1;");
  });

  it("rejects unsupported components before reading any file", async () => {
    const root = await createRepo({ "src/a.ts": numbered(3) });

    await expect(
      collectTargetedSource(
        [
          { component: "proj:src/a.ts", line: 1 },
          { component: "proj:src/../../etc/passwd.ts", line: 1 }
        ],
        options(root)
      )
    ).rejects.toThrow(SourceCollectionError);
  });

  it("fails when a referenced file does not exist locally", async () => {
    const root = await createRepo({ "src/a.ts": numbered(3) });

    await expect(
      collectTargetedSource(
        [{ component: "proj:src/missing.ts", line: 1 }],
        options(root)
      )
    ).rejects.toThrow(/does not exist locally/);
  });

  it("fails when the allowed source directory does not exist", async () => {
    const root = await createTempDir();

    await expect(
      collectTargetedSource(
        [{ component: "proj:src/a.ts", line: 1 }],
        options(root)
      )
    ).rejects.toThrow(/Source directory "src" does not exist locally/);
  });

  it("fails when an issue points beyond the end of the local file", async () => {
    const root = await createRepo({ "src/a.ts": numbered(3) });

    await expect(
      collectTargetedSource(
        [{ component: "proj:src/a.ts", line: 99 }],
        options(root)
      )
    ).rejects.toThrow(/points at line 99, but the local file has only 3 lines/);
  });

  it.each([
    ["a zero line", { line: 0 }],
    ["a fractional line", { line: 1.5 }],
    ["an inverted text range", { textRange: { startLine: 5, endLine: 2 } }],
    ["a zero-based text range", { textRange: { startLine: 0, endLine: 2 } }],
    ["a fractional text range", { textRange: { startLine: 1, endLine: 2.5 } }]
  ])("rejects malformed location data: %s", async (_name, location) => {
    const root = await createRepo({ "src/a.ts": numbered(10) });

    await expect(
      collectTargetedSource(
        [{ component: "proj:src/a.ts", ...location }],
        options(root)
      )
    ).rejects.toThrow(SourceCollectionError);
  });

  it("rejects a symlink that resolves outside the repository", async () => {
    const root = await createRepo({ "src/placeholder.ts": "x" });
    const outside = await createRepo({ "secret.ts": "const secret = 1;" });

    await symlink(join(outside, "secret.ts"), join(root, "src", "link.ts"));

    await expect(
      collectTargetedSource(
        [{ component: "proj:src/link.ts", line: 1 }],
        options(root)
      )
    ).rejects.toThrow(/outside the (repository root|allowed source directory)/);
  });

  it("rejects a symlink that leaves the allowed root but stays inside the repository", async () => {
    const root = await createRepo({
      "src/placeholder.ts": "x",
      "tests/other.ts": "const other = 1;"
    });

    await symlink(
      join(root, "tests", "other.ts"),
      join(root, "src", "link.ts")
    );

    await expect(
      collectTargetedSource(
        [{ component: "proj:src/link.ts", line: 1 }],
        options(root)
      )
    ).rejects.toThrow(/outside the allowed source directory/);
  });

  it("rejects an allowed root that is a symlink to a directory outside the repository", async () => {
    const root = await createTempDir();
    const outside = await createRepo({ "a.ts": "const leaked = true;" });

    await symlink(outside, join(root, "src"));

    await expect(
      collectTargetedSource(
        [{ component: "proj:src/a.ts", line: 1 }],
        options(root)
      )
    ).rejects.toThrow(/resolves outside the repository root/);
  });

  it("still allows an allowed root that is a symlink to another directory inside the repository", async () => {
    const root = await createRepo({ "lib-real/a.ts": "const ok = 1;" });

    await symlink(join(root, "lib-real"), join(root, "src"));

    await expect(
      collectTargetedSource(
        [{ component: "proj:src/a.ts", line: 1 }],
        options(root)
      )
    ).resolves.toContain("1: const ok = 1;");
  });

  it("rejects a directory whose name ends in .ts", async () => {
    const root = await createRepo({ "src/folder.ts/inner.ts": "x" });

    await expect(
      collectTargetedSource(
        [{ component: "proj:src/folder.ts", line: 1 }],
        options(root)
      )
    ).rejects.toThrow(/not a regular file/);
  });
});
