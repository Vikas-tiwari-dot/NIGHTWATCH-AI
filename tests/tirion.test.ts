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
