import { describe, expect, it } from "vitest";
import { guardProposal } from "../src/services/proposal-guard.js";

describe("proposal guard", () => {
  it("rejects a proposal contradicting verified API availability", () => {
    const result = guardProposal(
      "process.loadEnvFile is not a supported Node.js API.",
      "Node.js v26.14.0: typeof process.loadEnvFile === function."
    );

    expect(result.safe).toBe(false);
    expect(result.findings).toHaveLength(1);
  });

  it("allows a proposal without a known contradiction", () => {
    const result = guardProposal(
      "Improve error handling in the workflow.",
      "Node.js v26.14.0."
    );

    expect(result.safe).toBe(true);
    expect(result.findings).toHaveLength(0);
  });

  it("does not assume API availability without evidence", () => {
    const result = guardProposal(
      "process.loadEnvFile is not a supported Node.js API.",
      "No runtime API verification supplied."
    );

    expect(result.safe).toBe(true);
  });
});
