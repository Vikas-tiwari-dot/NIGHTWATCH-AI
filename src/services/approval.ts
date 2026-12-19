import { createHash } from "node:crypto";
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";

export type ApprovalStatus =
  | "APPROVED"
  | "REJECTED"
  | "BLOCKED"
  | "NOT_REQUIRED";

export interface ApprovalRecord {
  status: ApprovalStatus;
  proposalHash: string;
  requestedAt: string;
  decidedAt: string;
  reason?: string;
}

export function hashProposal(proposal: string): string {
  return createHash("sha256").update(proposal, "utf8").digest("hex");
}

export function evaluateApprovalResponse(
  proposal: string,
  response: string,
  requestedAt = new Date(),
  decidedAt = new Date()
): ApprovalRecord {
  const proposalHash = hashProposal(proposal);
  const confirmation = `APPROVE ${proposalHash}`;

  if (!proposal.trim()) {
    return {
      status: "BLOCKED",
      proposalHash,
      requestedAt: requestedAt.toISOString(),
      decidedAt: decidedAt.toISOString(),
      reason: "Empty proposal cannot be approved."
    };
  }

  if (response.trim() === confirmation) {
    return {
      status: "APPROVED",
      proposalHash,
      requestedAt: requestedAt.toISOString(),
      decidedAt: decidedAt.toISOString()
    };
  }

  return {
    status: "REJECTED",
    proposalHash,
    requestedAt: requestedAt.toISOString(),
    decidedAt: decidedAt.toISOString(),
    reason: "Exact proposal-bound confirmation was not provided."
  };
}

export async function requestHumanApproval(
  proposal: string
): Promise<ApprovalRecord> {
  const requestedAt = new Date();
  const proposalHash = hashProposal(proposal);

  const blocked = (reason: string): ApprovalRecord => ({
    status: "BLOCKED",
    proposalHash,
    requestedAt: requestedAt.toISOString(),
    decidedAt: new Date().toISOString(),
    reason
  });

  if (!proposal.trim()) {
    return blocked("Empty proposal cannot be approved.");
  }

  if (!stdin.isTTY || !stdout.isTTY) {
    return blocked("Human approval requires an interactive terminal.");
  }

  const confirmation = `APPROVE ${proposalHash}`;
  const terminal = createInterface({ input: stdin, output: stdout });

  try {
    console.log("\n🔐 HUMAN APPROVAL REQUIRED");
    console.log("Proposal SHA-256:", proposalHash);
    console.log("To approve this exact proposal, type:");
    console.log(confirmation);
    console.log("Any other response will reject the proposal.");

    const response = await terminal.question("\nConfirmation: ");

    return evaluateApprovalResponse(
      proposal,
      response,
      requestedAt,
      new Date()
    );
  } finally {
    terminal.close();
  }
}
