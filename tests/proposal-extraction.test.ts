import { describe, expect, it } from "vitest";
import { extractProposal, hasActualUnifiedDiff } from "../src/orchestrator.js";

describe("extractProposal", () => {
  it("extracts a direct string", () => {
    expect(extractProposal("  Safe proposal  ")).toBe("Safe proposal");
  });

  it("extracts Omega text content parts", () => {
    expect(
      extractProposal([
        { type: "text", text: "First part" },
        { type: "text", text: "Second part" }
      ])
    ).toBe("First part\nSecond part");
  });

  it("extracts legacy content objects", () => {
    expect(extractProposal({ content: "  Proposed change  " }))
      .toBe("Proposed change");
  });

  it("returns empty string for undefined output", () => {
    expect(extractProposal(undefined)).toBe("");
  });

  it("rejects unsupported content parts", () => {
    expect(
      extractProposal([
        { type: "text", text: "Proposal" },
        { type: "image", data: "abc" }
      ])
    ).toBe("");
  });

  it("rejects objects without supported content", () => {
    expect(extractProposal({ result: "Proposal" })).toBe("");
  });
});


describe("hasActualUnifiedDiff", () => {
  it("accepts a valid unified diff with changed lines", () => {
    const diff = [
      "--- a/src/example.ts",
      "+++ b/src/example.ts",
      "@@ -1 +1 @@",
      "-const value = 1;",
      "+const value = 2;"
    ].join("\n");

    expect(hasActualUnifiedDiff(diff)).toBe(true);
  });

  it("rejects an empty no-op diff", () => {
    const diff = [
      "--- a/",
      "+++ b/"
    ].join("\n");

    expect(hasActualUnifiedDiff(diff)).toBe(false);
  });

  it("rejects plain text without diff headers", () => {
    expect(hasActualUnifiedDiff("No changes required.")).toBe(false);
  });

  it("rejects file headers without a valid hunk", () => {
    const diff = [
      "--- a/src/example.ts",
      "+++ b/src/example.ts",
      "+const value = 2;"
    ].join("\n");

    expect(hasActualUnifiedDiff(diff)).toBe(false);
  });

  it("rejects malformed hunk headers", () => {
    const diff = [
      "--- a/src/example.ts",
      "+++ b/src/example.ts",
      "@@ invalid @@",
      "-old",
      "+new"
    ].join("\n");

    expect(hasActualUnifiedDiff(diff)).toBe(false);
  });
});
