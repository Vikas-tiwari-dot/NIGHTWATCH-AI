/**
 * Conservative request-size protection for NIGHTWATCH.
 *
 * Groq's on-demand tier rejects any single request larger than the model's
 * tokens-per-minute limit (8,000 for openai/gpt-oss-120b) with HTTP 413. Source
 * code tokenizes at roughly 3-4 bytes per token, so these byte budgets keep the
 * scanner request (instructions + input) well under that limit and leave room
 * for the model's reasoning and output.
 *
 * Nothing in this module truncates data. Oversized input is always rejected
 * with a clear error so that no analysis is ever run on silently partial input.
 */

/** Maximum UTF-8 bytes of source excerpts placed in the workflow input. */
export const MAX_SOURCE_CONTEXT_BYTES = 8 * 1024;

/** Maximum UTF-8 bytes of the complete serialized workflow input. */
export const MAX_WORKFLOW_INPUT_BYTES = 12 * 1024;

export class PayloadTooLargeError extends Error {
  readonly label: string;
  readonly actualBytes: number;
  readonly limitBytes: number;

  constructor(label: string, actualBytes: number, limitBytes: number) {
    super(
      `${label} is ${actualBytes} bytes, which exceeds the ${limitBytes}-byte limit. ` +
        "Nothing was truncated. Reduce the number of unresolved SonarQube issues " +
        "or the affected source ranges and run again."
    );
    this.name = "PayloadTooLargeError";
    this.label = label;
    this.actualBytes = actualBytes;
    this.limitBytes = limitBytes;
  }
}

export class InvalidWorkflowInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidWorkflowInputError";
  }
}

export function utf8ByteLength(value: string): number {
  return Buffer.byteLength(value, "utf8");
}

export function assertWithinByteBudget(
  label: string,
  value: string,
  limitBytes: number
): void {
  const actualBytes = utf8ByteLength(value);

  if (actualBytes > limitBytes) {
    throw new PayloadTooLargeError(label, actualBytes, limitBytes);
  }
}

export interface WorkflowInput {
  sourceCode: string;
  sonarIssues: unknown[];
  sonarIssueCount: number;
}

/**
 * Serializes the workflow input and enforces both the source-context budget
 * and the total input budget before Omega is started.
 */
export function buildWorkflowInput(input: WorkflowInput): string {
  assertWithinByteBudget(
    "Source context",
    input.sourceCode,
    MAX_SOURCE_CONTEXT_BYTES
  );

  const serialized = JSON.stringify(input);

  assertWithinByteBudget(
    "Workflow input",
    serialized,
    MAX_WORKFLOW_INPUT_BYTES
  );

  return serialized;
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1;
}

function validateIssue(issue: unknown, index: number): void {
  const where = `SonarQube issue #${index + 1}`;

  if (typeof issue !== "object" || issue === null || Array.isArray(issue)) {
    throw new InvalidWorkflowInputError(`${where} must be an object.`);
  }

  const record = issue as Record<string, unknown>;

  for (const field of ["key", "rule", "component"]) {
    if (typeof record[field] !== "string" || record[field] === "") {
      throw new InvalidWorkflowInputError(
        `${where} field '${field}' must be a non-empty string.`
      );
    }
  }

  for (const field of ["severity", "type", "message"]) {
    if (typeof record[field] !== "string") {
      throw new InvalidWorkflowInputError(
        `${where} field '${field}' must be a string.`
      );
    }
  }

  if (record.line !== undefined && !isPositiveInteger(record.line)) {
    throw new InvalidWorkflowInputError(
      `${where} field 'line' must be a positive integer.`
    );
  }

  if (record.textRange !== undefined) {
    const range = record.textRange as Record<string, unknown> | null;

    if (
      typeof range !== "object" ||
      range === null ||
      !isPositiveInteger(range.startLine) ||
      !isPositiveInteger(range.endLine) ||
      range.startLine > range.endLine
    ) {
      throw new InvalidWorkflowInputError(
        `${where} field 'textRange' must have positive integer startLine <= endLine.`
      );
    }
  }
}

/**
 * Validates a serialized workflow input (for example one restored from a
 * checkpoint) and returns it parsed. Throws instead of repairing or truncating.
 */
export function parseWorkflowInput(raw: unknown): WorkflowInput {
  if (typeof raw !== "string") {
    throw new InvalidWorkflowInputError("Workflow input must be a JSON string.");
  }

  assertWithinByteBudget("Workflow input", raw, MAX_WORKFLOW_INPUT_BYTES);

  let parsed: unknown;

  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new InvalidWorkflowInputError("Workflow input is not valid JSON.");
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new InvalidWorkflowInputError("Workflow input must be a JSON object.");
  }

  const candidate = parsed as Record<string, unknown>;

  if (typeof candidate.sourceCode !== "string") {
    throw new InvalidWorkflowInputError(
      "Workflow input field 'sourceCode' must be a string."
    );
  }

  if (!Array.isArray(candidate.sonarIssues)) {
    throw new InvalidWorkflowInputError(
      "Workflow input field 'sonarIssues' must be an array."
    );
  }

  if (
    typeof candidate.sonarIssueCount !== "number" ||
    !Number.isInteger(candidate.sonarIssueCount) ||
    candidate.sonarIssueCount < 0
  ) {
    throw new InvalidWorkflowInputError(
      "Workflow input field 'sonarIssueCount' must be a non-negative integer."
    );
  }

  if (candidate.sonarIssueCount !== candidate.sonarIssues.length) {
    throw new InvalidWorkflowInputError(
      `Workflow input reports ${candidate.sonarIssueCount} SonarQube issues but contains ` +
        `${candidate.sonarIssues.length}; refusing to analyze partial results.`
    );
  }

  const seenKeys = new Set<string>();

  candidate.sonarIssues.forEach((issue, index) => {
    validateIssue(issue, index);

    const key = (issue as Record<string, unknown>).key as string;

    if (seenKeys.has(key)) {
      throw new InvalidWorkflowInputError(
        `Workflow input contains duplicate SonarQube issue key ${JSON.stringify(key)}.`
      );
    }

    seenKeys.add(key);
  });

  assertWithinByteBudget(
    "Source context",
    candidate.sourceCode,
    MAX_SOURCE_CONTEXT_BYTES
  );

  return {
    sourceCode: candidate.sourceCode,
    sonarIssues: candidate.sonarIssues,
    sonarIssueCount: candidate.sonarIssueCount
  };
}
