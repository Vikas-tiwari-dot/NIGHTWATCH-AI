import { createHash } from "node:crypto";
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { isNonInteractive } from "../exit-codes.js";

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

type ApprovalTerminal = {
  question(prompt: string): Promise<string>;
  close(): void;
};

type ApprovalPromptOptions = {
  inputIsTTY?: boolean;
  outputIsTTY?: boolean;
  createTerminal?: () => ApprovalTerminal;
};

export async function requestHumanApproval(
  proposal: string,
  options: ApprovalPromptOptions = {}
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

  if (isNonInteractive()) {
    return blocked(
      "Non-interactive run: human approval cannot be requested. " +
        "Review the saved evidence file; nothing was applied."
    );
  }

  const inputIsTTY = options.inputIsTTY ?? Boolean(stdin.isTTY);
  const outputIsTTY = options.outputIsTTY ?? Boolean(stdout.isTTY);

  if (!inputIsTTY || !outputIsTTY) {
    return blocked("Human approval requires an interactive terminal.");
  }

  const confirmation = `APPROVE ${proposalHash}`;
  const terminal = options.createTerminal
    ? options.createTerminal()
    : createInterface({ input: stdin, output: stdout });

  try {
    console.log("\n🔐 HUMAN APPROVAL REQUIRED");
    console.log("\n----- PROPOSAL (what you are approving) -----");
    console.log(proposal);
    console.log("----- END PROPOSAL -----\n");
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
