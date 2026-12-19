import { describe, expect, it } from "vitest";
import { extractProposal } from "../src/orchestrator.js";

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
