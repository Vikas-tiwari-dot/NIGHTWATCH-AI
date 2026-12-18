import { describe, expect, it } from "vitest";
import { extractReviewJson } from "../src/services/tirion.js";

describe("Tirion JSON response parsing", () => {
  it("preserves plain JSON", () => {
    expect(extractReviewJson('{"verdict":"APPROVE"}'))
      .toBe('{"verdict":"APPROVE"}');
  });

  it("removes JSON Markdown fences", () => {
    expect(extractReviewJson('```json\n{"verdict":"APPROVE"}\n```'))
      .toBe('{"verdict":"APPROVE"}');
  });

  it("handles whitespace before the closing fence", () => {
    expect(extractReviewJson('```json\n{"verdict":"APPROVE"}  \n```'))
      .toBe('{"verdict":"APPROVE"}');
  });

  it("handles a response without a closing fence", () => {
    expect(extractReviewJson('```json\n{"verdict":"APPROVE"}'))
      .toBe('{"verdict":"APPROVE"}');
  });
});

describe("Tirion review validation", () => {
  it("accepts a valid APPROVE review", async () => {
    const { validateReview } = await import("../src/services/tirion.js");

    expect(validateReview({
      verdict: "APPROVE",
      findings: [],
      false_positives: [],
      safety_concerns: [],
      recommendation: "The proposal is safe."
    })).toMatchObject({
      verdict: "APPROVE",
      humanApprovalRequired: true
    });
  });

  it("accepts a valid REJECT review", async () => {
    const { validateReview } = await import("../src/services/tirion.js");

    expect(validateReview({
      verdict: "REJECT",
      findings: ["Unsafe change"],
      false_positives: [],
      safety_concerns: ["Potential data loss"],
      recommendation: "Do not proceed."
    })?.verdict).toBe("REJECT");
  });

  it("rejects null and non-object values", async () => {
    const { validateReview } = await import("../src/services/tirion.js");

    expect(validateReview(null)).toBeNull();
    expect(validateReview("APPROVE")).toBeNull();
    expect(validateReview(42)).toBeNull();
  });

  it("rejects invalid verdicts", async () => {
    const { validateReview } = await import("../src/services/tirion.js");

    expect(validateReview({
      verdict: "MAYBE",
      findings: [],
      false_positives: [],
      safety_concerns: [],
      recommendation: "Review."
    })).toBeNull();
  });

  it("rejects missing or invalid arrays", async () => {
    const { validateReview } = await import("../src/services/tirion.js");

    expect(validateReview({
      verdict: "APPROVE",
      findings: "none",
      false_positives: [],
      safety_concerns: [],
      recommendation: "Review."
    })).toBeNull();
  });

  it("rejects non-string array entries", async () => {
    const { validateReview } = await import("../src/services/tirion.js");

    expect(validateReview({
      verdict: "APPROVE",
      findings: [123],
      false_positives: [],
      safety_concerns: [],
      recommendation: "Review."
    })).toBeNull();
  });

  it("rejects blank recommendations", async () => {
    const { validateReview } = await import("../src/services/tirion.js");

    expect(validateReview({
      verdict: "APPROVE",
      findings: [],
      false_positives: [],
      safety_concerns: [],
      recommendation: "   "
    })).toBeNull();
  });
});

describe("Tirion false positive validation", () => {
  it("rejects non-string false positive entries", async () => {
    const { validateReview } = await import("../src/services/tirion.js");

    expect(validateReview({
      verdict: "APPROVE",
      findings: [],
      false_positives: [123],
      safety_concerns: [],
      recommendation: "Review."
    })).toBeNull();
  });
});
