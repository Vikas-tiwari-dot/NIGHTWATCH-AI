import { describe, expect, it } from "vitest";
import {
  evaluateApprovalResponse,
  hashProposal
} from "../src/services/approval.js";

describe("human approval service", () => {
  const proposal = "Proposed safe change.";
  const requestedAt = new Date("2026-12-19T10:00:00.000Z");
  const decidedAt = new Date("2026-12-19T10:01:00.000Z");

  it("approves only the exact proposal-bound confirmation", () => {
    const hash = hashProposal(proposal);

    const result = evaluateApprovalResponse(
      proposal,
      `APPROVE ${hash}`,
      requestedAt,
      decidedAt
    );

    expect(result.status).toBe("APPROVED");
    expect(result.proposalHash).toBe(hash);
  });

  it("rejects a generic yes response", () => {
    const result = evaluateApprovalResponse(
      proposal,
      "yes",
      requestedAt,
      decidedAt
    );

    expect(result.status).toBe("REJECTED");
  });

  it("rejects a confirmation for a different proposal", () => {
    const wrongHash = hashProposal("Different proposal");

    const result = evaluateApprovalResponse(
      proposal,
      `APPROVE ${wrongHash}`,
      requestedAt,
      decidedAt
    );

    expect(result.status).toBe("REJECTED");
  });

  it("rejects incorrect capitalization or extra text", () => {
    const hash = hashProposal(proposal);

    const result = evaluateApprovalResponse(
      proposal,
      `approve ${hash} please`,
      requestedAt,
      decidedAt
    );

    expect(result.status).toBe("REJECTED");
  });

  it("blocks an empty proposal", () => {
    const result = evaluateApprovalResponse(
      "",
      "APPROVE anything",
      requestedAt,
      decidedAt
    );

    expect(result.status).toBe("BLOCKED");
  });

  it("records the full SHA-256 hash and timestamps", () => {
    const result = evaluateApprovalResponse(
      proposal,
      "no",
      requestedAt,
      decidedAt
    );

    expect(result.proposalHash).toMatch(/^[a-f0-9]{64}$/);
    expect(result.requestedAt).toBe(requestedAt.toISOString());
    expect(result.decidedAt).toBe(decidedAt.toISOString());
  });
});
