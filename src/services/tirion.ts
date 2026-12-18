import { guardProposal } from "./proposal-guard.js";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  mkdtemp,
  readFile,
  rm,
  writeFile
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

const execFileAsync = promisify(execFile);

export interface TirionReviewInput {
  proposal: string;
  sourceContext?: string;
}

export interface TirionReview {
  verdict: "APPROVE" | "REJECT";
  findings: string[];
  false_positives: string[];
  safety_concerns: string[];
  recommendation: string;
  humanApprovalRequired: true;
  error?: string;
}

function rejectedReview(error: string): TirionReview {
  return {
    verdict: "REJECT",
    findings: [],
    false_positives: [],
    safety_concerns: [error],
    recommendation: "Review failed. Require a new review and human approval.",
    humanApprovalRequired: true,
    error
  };
}

export function validateReview(value: unknown): TirionReview | null {
  if (typeof value !== "object" || value === null) return null;

  const review = value as Record<string, unknown>;

  if (
    (review.verdict !== "APPROVE" && review.verdict !== "REJECT") ||
    !Array.isArray(review.findings) ||
    !review.findings.every((item) => typeof item === "string") ||
    !Array.isArray(review.false_positives) ||
    !review.false_positives.every((item) => typeof item === "string") ||
    !Array.isArray(review.safety_concerns) ||
    !review.safety_concerns.every((item) => typeof item === "string") ||
    typeof review.recommendation !== "string" ||
    !review.recommendation.trim()
  ) {
    return null;
  }

  return {
    verdict: review.verdict,
    findings: review.findings,
    false_positives: review.false_positives,
    safety_concerns: review.safety_concerns,
    recommendation: review.recommendation,
    humanApprovalRequired: true
  };
}

export function extractReviewJson(rawReview: string): string {
  let jsonText = rawReview.trim().replace(/^```(?:json)?\s*/i, "");

  if (jsonText.endsWith("```")) {
    jsonText = jsonText.slice(0, -3);
  }

  return jsonText.trim();
}

export async function reviewTirionProposal(
  input: TirionReviewInput
): Promise<TirionReview> {
  if (!input.proposal.trim()) {
    return rejectedReview("Empty proposal cannot be reviewed.");
  }
    const guard = guardProposal(
      input.proposal,
      input.sourceContext ?? ""
    );

    if (!guard.safe) {
      return {
        ...rejectedReview("Proposal contradicted verified source context."),
        findings: guard.findings,
        safety_concerns: guard.findings
      };
    }


  const directory = await mkdtemp(
    path.join(tmpdir(), "nightwatch-tirion-")
  );

  const promptPath = path.join(directory, "review-prompt.txt");
  const resultPath = path.join(directory, "result.json");
  const outputPath = path.join(directory, "review.json");

  const prompt = `
You are an independent code-review auditor.

Review the proposed code changes against the supplied source context.
Do not edit files. Do not execute commands. Do not call tools.
Do not claim tests passed unless evidence is supplied.
Do not invent findings or Node.js/API facts.

Return ONLY one valid JSON object, without Markdown fences,
using exactly this structure:

{
  "verdict": "APPROVE or REJECT",
  "findings": ["verified findings"],
  "false_positives": ["claims that are incorrect"],
  "safety_concerns": ["safety concerns"],
  "recommendation": "short recommendation"
}

Reject proposals with unsupported assumptions, unsafe changes,
or insufficient evidence. Approval means only that the proposal
passes this independent review. It does NOT authorize applying
or merging any changes.

SOURCE CONTEXT:
${input.sourceContext ?? "No source context supplied."}

PROPOSAL:
${input.proposal}
`;

  try {
    await writeFile(promptPath, prompt, "utf8");

    await execFileAsync(
      "tirion",
      [
        "--build-provider-profile", "ollama-2",
        "--build-base-model", "qwen2.5-coder:3b",
        "--mode", "ask",
        "--access", "manual",
        "--prompt-permission-mode", "fail-on-ask",
        "--reasoning-effort", "off",
        "--max-model-requests", "1",
        "--no-subagents",
        "--timeout", "180",
        "--prompt", `@${promptPath}`,
        "--format", "result-json",
        "--result-file", resultPath,
        "--output-last-message", outputPath
      ],
      {
        timeout: 210_000,
        maxBuffer: 2 * 1024 * 1024,
        encoding: "utf8"
      }
    );

    const aggregate = JSON.parse(
      await readFile(resultPath, "utf8")
    ) as {
      outcome?: { status?: string };
      exit_code?: number;
    };

    if (
      aggregate.outcome?.status !== "completed" ||
      aggregate.exit_code !== 0
    ) {
      return rejectedReview("Tirion did not complete successfully.");
    }

    const rawReview = await readFile(outputPath, "utf8");
    const jsonText = extractReviewJson(rawReview);

    const parsed: unknown = JSON.parse(jsonText);
    const validated = validateReview(parsed);

    if (!validated) {
      return rejectedReview("Tirion returned an invalid review structure.");
    }

    return validated;
  } catch (error) {
    const message =
      error instanceof Error ? error.message : String(error);

    return rejectedReview(`Tirion review failed: ${message}`);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
