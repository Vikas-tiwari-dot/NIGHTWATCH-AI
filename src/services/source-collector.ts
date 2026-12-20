import { constants } from "node:fs";
import { open, readFile, readdir, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { SONAR_PROJECT_KEY } from "./sonarqube.js";
import {
  MAX_SOURCE_CONTEXT_BYTES,
  assertWithinByteBudget
} from "./payload-guard.js";

export const DEFAULT_ALLOWED_ROOTS: readonly string[] = ["src"];
export const DEFAULT_CONTEXT_LINES = 10;

export class SourceCollectionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SourceCollectionError";
  }
}

/**
 * Legacy whole-tree collector. Retained for callers that want every .ts file
 * under a directory; the orchestrator uses collectTargetedSource instead so the
 * model request stays within the payload budget.
 */
export async function collectSourceFiles(
  directory = "src"
): Promise<string> {
  const entries = await readdir(directory, { withFileTypes: true });
  const files: string[] = [];

  for (const entry of entries) {
    const fullPath = `${directory}/${entry.name}`;

    if (entry.isDirectory()) {
      files.push(await collectSourceFiles(fullPath));
    } else if (entry.isFile() && entry.name.endsWith(".ts")) {
      const content = await readFile(fullPath, "utf8");
      files.push(`\n--- FILE: ${fullPath} ---\n${content}`);
    }
  }

  return files.join("\n");
}

export interface SourceIssueRef {
  component: string;
  line?: number;
  textRange?: { startLine: number; endLine: number };
}

export interface TargetedSourceOptions {
  /** Repository root that component paths are resolved against. */
  rootDirectory?: string;
  /** SonarCloud project key prefix expected on every component. */
  projectKey?: string;
  /** Top-level directories source files may be read from. */
  allowedRoots?: readonly string[];
  /** Lines of surrounding context included before and after each issue. */
  contextLines?: number;
  /** UTF-8 byte budget for the complete result. */
  maxBytes?: number;
}

function quote(value: unknown): string {
  return JSON.stringify(String(value)).slice(0, 200);
}

function rejectComponent(component: unknown, reason: string): never {
  throw new SourceCollectionError(
    `Unsupported SonarCloud component ${quote(component)}: ${reason}.`
  );
}

/**
 * Converts a SonarCloud component key ("<projectKey>:<relative/path>") into a
 * validated repository-relative POSIX path. Rejects traversal, absolute paths,
 * backslashes, control characters, other projects and unsupported locations or
 * file types. Never repairs or normalizes a suspicious path.
 */
export function componentToRelativePath(
  component: string,
  projectKey: string = SONAR_PROJECT_KEY,
  allowedRoots: readonly string[] = DEFAULT_ALLOWED_ROOTS
): string {
  const prefix = `${projectKey}:`;

  if (typeof component !== "string" || !component.startsWith(prefix)) {
    return rejectComponent(
      component,
      `it is not a file component of project ${projectKey}`
    );
  }

  const relative = component.slice(prefix.length);

  if (relative.length === 0) {
    return rejectComponent(component, "it has no file path");
  }

  if (/[\u0000-\u001f\u007f\\:]/.test(relative)) {
    return rejectComponent(
      component,
      "the path contains control characters, backslashes or colons"
    );
  }

  const segments = relative.split("/");

  if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) {
    return rejectComponent(
      component,
      "the path is absolute or contains empty, '.' or '..' segments"
    );
  }

  if (segments.length < 2 || !allowedRoots.includes(segments[0])) {
    return rejectComponent(
      component,
      `files must be inside one of: ${allowedRoots.join(", ")}`
    );
  }

  if (!relative.endsWith(".ts")) {
    return rejectComponent(component, "only .ts files are supported");
  }

  return relative;
}

interface LineRange {
  start: number;
  end: number;
}

function splitLines(content: string): string[] {
  const lines = content.split(/\r?\n/);

  if (lines.length > 0 && lines[lines.length - 1] === "") {
    lines.pop();
  }

  return lines;
}

function issueRange(issue: SourceIssueRef): LineRange | "all" {
  const range = issue.textRange;

  if (range !== undefined) {
    if (
      !Number.isInteger(range.startLine) ||
      !Number.isInteger(range.endLine) ||
      range.startLine < 1 ||
      range.endLine < range.startLine
    ) {
      throw new SourceCollectionError(
        `Issue in ${quote(issue.component)} has an invalid text range.`
      );
    }

    return { start: range.startLine, end: range.endLine };
  }

  if (issue.line !== undefined) {
    if (!Number.isInteger(issue.line) || issue.line < 1) {
      throw new SourceCollectionError(
        `Issue in ${quote(issue.component)} has an invalid line number.`
      );
    }

    return { start: issue.line, end: issue.line };
  }

  return "all";
}

function mergeRanges(ranges: LineRange[]): LineRange[] {
  const sorted = [...ranges].sort((a, b) => a.start - b.start);
  const merged: LineRange[] = [];

  for (const range of sorted) {
    const last = merged[merged.length - 1];

    if (last && range.start <= last.end + 1) {
      last.end = Math.max(last.end, range.end);
    } else {
      merged.push({ ...range });
    }
  }

  return merged;
}

async function resolveSafeFile(
  rootReal: string,
  relative: string,
  allowedRootReal: string
): Promise<string> {
  const target = path.resolve(rootReal, relative);

  if (!target.startsWith(rootReal + path.sep)) {
    throw new SourceCollectionError(
      `Path ${quote(relative)} resolves outside the repository root.`
    );
  }

  let real: string;

  try {
    real = await realpath(target);
  } catch {
    throw new SourceCollectionError(
      `Source file ${quote(relative)} referenced by SonarCloud does not exist locally. ` +
        "The local checkout may differ from the analyzed commit."
    );
  }

  if (!real.startsWith(allowedRootReal + path.sep)) {
    throw new SourceCollectionError(
      `Path ${quote(relative)} resolves outside the allowed source directory.`
    );
  }

  if (!(await stat(real)).isFile()) {
    throw new SourceCollectionError(
      `Path ${quote(relative)} is not a regular file.`
    );
  }

  return real;
}

/**
 * Reads a file already validated by resolveSafeFile. The file is opened
 * without following a final symlink, and its identity (device and inode) must
 * match the one that was validated, which detects the file being swapped for a
 * different one between validation and reading. A swap of an intermediate
 * directory by a local attacker with write access in the instant between the
 * two steps cannot be ruled out entirely.
 */
async function readValidatedFile(real: string, relative: string): Promise<string> {
  const validated = await stat(real);
  const handle = await open(
    real,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)
  );

  try {
    const opened = await handle.stat();

    if (
      !opened.isFile() ||
      opened.dev !== validated.dev ||
      opened.ino !== validated.ino
    ) {
      throw new SourceCollectionError(
        `File ${quote(relative)} changed between validation and reading.`
      );
    }

    return await handle.readFile("utf8");
  } finally {
    await handle.close();
  }
}

/**
 * Collects only the source lines SonarCloud reported on, each with surrounding
 * context. Output lines are prefixed with their 1-based line number so excerpt
 * content can never be mistaken for a file header. Throws rather than omitting
 * or truncating anything.
 */
export async function collectTargetedSource(
  issues: readonly SourceIssueRef[],
  options: TargetedSourceOptions = {}
): Promise<string> {
  if (issues.length === 0) {
    return "";
  }

  const projectKey = options.projectKey ?? SONAR_PROJECT_KEY;
  const allowedRoots = options.allowedRoots ?? DEFAULT_ALLOWED_ROOTS;
  const contextLines = options.contextLines ?? DEFAULT_CONTEXT_LINES;
  const maxBytes = options.maxBytes ?? MAX_SOURCE_CONTEXT_BYTES;

  const byPath = new Map<string, SourceIssueRef[]>();

  for (const issue of issues) {
    const relative = componentToRelativePath(
      issue.component,
      projectKey,
      allowedRoots
    );

    byPath.set(relative, [...(byPath.get(relative) ?? []), issue]);
  }

  const rootReal = await realpath(
    path.resolve(options.rootDirectory ?? process.cwd())
  );

  const blocks: string[] = [];

  for (const relative of [...byPath.keys()].sort((a, b) => a.localeCompare(b))) {
    const topLevel = relative.split("/")[0];
    let allowedRootReal: string;

    try {
      allowedRootReal = await realpath(path.join(rootReal, topLevel));
    } catch {
      throw new SourceCollectionError(
        `Source directory ${quote(topLevel)} does not exist locally.`
      );
    }

    if (!allowedRootReal.startsWith(rootReal + path.sep)) {
      throw new SourceCollectionError(
        `Source directory ${quote(topLevel)} resolves outside the repository root.`
      );
    }

    const file = await resolveSafeFile(rootReal, relative, allowedRootReal);
    const lines = splitLines(await readValidatedFile(file, relative));
    const total = lines.length;
    const wanted: LineRange[] = [];
    let wholeFile = false;

    for (const issue of byPath.get(relative) ?? []) {
      const range = issueRange(issue);

      if (range === "all") {
        wholeFile = true;
      } else if (range.end > total) {
        throw new SourceCollectionError(
          `Issue in ${quote(relative)} points at line ${range.end}, but the local file ` +
            `has only ${total} lines. The local checkout may differ from the analyzed commit.`
        );
      } else {
        wanted.push({
          start: Math.max(1, range.start - contextLines),
          end: Math.min(total, range.end + contextLines)
        });
      }
    }

    if (wholeFile && total === 0) {
      blocks.push(`--- FILE: ${relative} (empty file) ---`);
      continue;
    }

    const ranges = wholeFile
      ? [{ start: 1, end: total }]
      : mergeRanges(wanted);

    for (const range of ranges) {
      const excerpt = lines
        .slice(range.start - 1, range.end)
        .map((line, index) => `${range.start + index}: ${line}`);

      blocks.push(
        `--- FILE: ${relative} (lines ${range.start}-${range.end} of ${total}) ---`,
        ...excerpt
      );
    }
  }

  const result = blocks.join("\n");

  assertWithinByteBudget("Source context", result, maxBytes);

  return result;
}
