import { describe, expect, it } from "vitest";
import {
  InvalidWorkflowInputError,
  MAX_SOURCE_CONTEXT_BYTES,
  MAX_WORKFLOW_INPUT_BYTES,
  PayloadTooLargeError,
  assertWithinByteBudget,
  buildWorkflowInput,
  parseWorkflowInput,
  utf8ByteLength
} from "../src/services/payload-guard.js";

const issue = {
  key: "A",
  rule: "typescript:S1",
  severity: "MAJOR",
  type: "BUG",
  component: "proj:src/a.ts",
  message: "Example",
  line: 3
};

const valid = {
  sourceCode: "1: const a = 1;",
  sonarIssues: [issue],
  sonarIssueCount: 1
};

describe("byte budgets", () => {
  it("are conservative relative to Groq's 8,000 tokens-per-minute limit", () => {
    expect(MAX_SOURCE_CONTEXT_BYTES).toBeLessThan(MAX_WORKFLOW_INPUT_BYTES);
    expect(MAX_WORKFLOW_INPUT_BYTES).toBeLessThanOrEqual(16 * 1024);
  });

  it("counts UTF-8 bytes rather than characters", () => {
    expect(utf8ByteLength("abc")).toBe(3);
    expect(utf8ByteLength("é")).toBe(2);
    expect(utf8ByteLength("日本")).toBe(6);
    expect(utf8ByteLength("😀")).toBe(4);
  });

  it("accepts a value exactly at the limit and rejects one byte over", () => {
    expect(() => assertWithinByteBudget("Thing", "a".repeat(10), 10)).not.toThrow();

    const error = (() => {
      try {
        assertWithinByteBudget("Thing", "a".repeat(11), 10);
      } catch (caught) {
        return caught as PayloadTooLargeError;
      }
    })();

    expect(error).toBeInstanceOf(PayloadTooLargeError);
    expect(error?.name).toBe("PayloadTooLargeError");
    expect(error?.label).toBe("Thing");
    expect(error?.actualBytes).toBe(11);
    expect(error?.limitBytes).toBe(10);
    expect(error?.message).toContain("Nothing was truncated");
  });
});

describe("buildWorkflowInput", () => {
  it("serializes a valid input unchanged", () => {
    const serialized = buildWorkflowInput(valid);

    expect(JSON.parse(serialized)).toEqual(valid);
  });

  it("rejects oversized source context", () => {
    expect(() =>
      buildWorkflowInput({
        ...valid,
        sourceCode: "a".repeat(MAX_SOURCE_CONTEXT_BYTES + 1)
      })
    ).toThrow(/Source context is \d+ bytes/);
  });

  it("rejects an oversized total input even when source context fits", () => {
    const issues = Array.from({ length: 400 }, (_, index) => ({
      key: `ISSUE-${index}`,
      message: "x".repeat(40)
    }));

    expect(() =>
      buildWorkflowInput({
        sourceCode: "1: ok",
        sonarIssues: issues,
        sonarIssueCount: issues.length
      })
    ).toThrow(/Workflow input is \d+ bytes/);
  });

  it("counts multi-byte characters against the budget", () => {
    expect(() =>
      buildWorkflowInput({
        ...valid,
        sourceCode: "é".repeat(MAX_SOURCE_CONTEXT_BYTES / 2 + 1)
      })
    ).toThrow(PayloadTooLargeError);
  });
});

describe("parseWorkflowInput", () => {
  it("accepts a valid serialized input", () => {
    expect(parseWorkflowInput(JSON.stringify(valid))).toEqual(valid);
  });

  it("accepts the zero-issue input", () => {
    const empty = { sourceCode: "", sonarIssues: [], sonarIssueCount: 0 };

    expect(parseWorkflowInput(JSON.stringify(empty))).toEqual(empty);
  });

  it.each([
    ["a non-string", { not: "a string" }, /must be a JSON string/],
    ["invalid JSON", "{not json", /not valid JSON/],
    ["a JSON array", "[]", /must be a JSON object/],
    ["JSON null", "null", /must be a JSON object/],
    ["a JSON string", '"text"', /must be a JSON object/],
    [
      "a missing sourceCode",
      JSON.stringify({ sonarIssues: [], sonarIssueCount: 0 }),
      /'sourceCode' must be a string/
    ],
    [
      "non-array sonarIssues",
      JSON.stringify({ sourceCode: "", sonarIssues: {}, sonarIssueCount: 0 }),
      /'sonarIssues' must be an array/
    ],
    [
      "a string sonarIssueCount",
      JSON.stringify({ sourceCode: "", sonarIssues: [], sonarIssueCount: "0" }),
      /'sonarIssueCount' must be a non-negative integer/
    ],
    [
      "a negative sonarIssueCount",
      JSON.stringify({ sourceCode: "", sonarIssues: [], sonarIssueCount: -1 }),
      /'sonarIssueCount' must be a non-negative integer/
    ],
    [
      "a fractional sonarIssueCount",
      JSON.stringify({ sourceCode: "", sonarIssues: [], sonarIssueCount: 0.5 }),
      /'sonarIssueCount' must be a non-negative integer/
    ],
    [
      "a count that does not match the issues (partial results)",
      JSON.stringify({ sourceCode: "", sonarIssues: [{}], sonarIssueCount: 250 }),
      /refusing to analyze partial results/
    ]
  ])("rejects %s", (_name, raw, message) => {
    expect(() => parseWorkflowInput(raw)).toThrow(InvalidWorkflowInputError);
    expect(() => parseWorkflowInput(raw)).toThrow(message);
  });

  it("rejects an oversized serialized input before parsing it", () => {
    const raw = JSON.stringify({
      sourceCode: "",
      sonarIssues: [],
      sonarIssueCount: 0,
      padding: "x".repeat(MAX_WORKFLOW_INPUT_BYTES)
    });

    expect(() => parseWorkflowInput(raw)).toThrow(PayloadTooLargeError);
  });

  it("rejects an old-style checkpoint input that embeds an entire source tree", () => {
    const legacy = JSON.stringify({
      sourceCode: "x".repeat(34_000),
      sonarIssues: [],
      sonarIssueCount: 0
    });

    expect(() => parseWorkflowInput(legacy)).toThrow(PayloadTooLargeError);
  });

  it("rejects oversized source context inside an otherwise small total", () => {
    const raw = JSON.stringify({
      sourceCode: "a".repeat(MAX_SOURCE_CONTEXT_BYTES + 1),
      sonarIssues: [],
      sonarIssueCount: 0
    });

    expect(() => parseWorkflowInput(raw)).toThrow(/Source context is/);
  });

  it("accepts an issue with a text range and tolerates missing optional fields", () => {
    const withRange = {
      ...valid,
      sonarIssues: [{ ...issue, line: undefined, textRange: { startLine: 2, endLine: 4 } }]
    };

    expect(() => parseWorkflowInput(JSON.stringify(withRange))).not.toThrow();
  });

  const withIssue = (override: unknown) =>
    JSON.stringify({ ...valid, sonarIssues: [override] });

  it.each([
    ["a non-object issue", "text", /#1 must be an object/],
    ["a null issue", null, /#1 must be an object/],
    ["an array issue", [], /#1 must be an object/],
    ["a missing key", { ...issue, key: undefined }, /'key' must be a non-empty string/],
    ["an empty rule", { ...issue, rule: "" }, /'rule' must be a non-empty string/],
    ["a numeric component", { ...issue, component: 7 }, /'component' must be a non-empty string/],
    ["a missing message", { ...issue, message: undefined }, /'message' must be a string/],
    ["a numeric severity", { ...issue, severity: 5 }, /'severity' must be a string/],
    ["a zero line", { ...issue, line: 0 }, /'line' must be a positive integer/],
    ["a fractional line", { ...issue, line: 1.5 }, /'line' must be a positive integer/],
    ["an inverted text range", { ...issue, textRange: { startLine: 9, endLine: 2 } }, /'textRange'/],
    ["a null text range", { ...issue, textRange: null }, /'textRange'/]
  ])("rejects %s", (_name, override, message) => {
    expect(() => parseWorkflowInput(withIssue(override))).toThrow(InvalidWorkflowInputError);
    expect(() => parseWorkflowInput(withIssue(override))).toThrow(message);
  });

  it("rejects duplicate issue keys even when the count matches", () => {
    const raw = JSON.stringify({
      sourceCode: "",
      sonarIssues: [issue, { ...issue }],
      sonarIssueCount: 2
    });

    expect(() => parseWorkflowInput(raw)).toThrow(/duplicate SonarQube issue key "A"/);
  });
});
