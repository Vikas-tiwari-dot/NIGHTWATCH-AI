import {
  defineWorkflow,
  inputStep,
  agentStep,
  outputStep
} from "@future-agi/omega-core/framework";

import { scanner } from "../agents/scanner.js";
import { fixer } from "../agents/fixer.js";

export const nightwatchWorkflow = defineWorkflow({
  name: "NIGHTWATCH AI Engineering Workflow",
  description:
    "Analyze source code and SonarQube findings, then propose safe fixes through coordinated Omega agents.",
  steps: [
    inputStep("input"),
    agentStep("scanner", scanner, {
      inline: true,
      input: `Analyze this workflow input. It is a JSON string containing:
- sourceCode: line-numbered excerpts of the source lines reported by SonarQube (not complete files)
- sonarIssues: unresolved SonarQube Cloud findings
- sonarIssueCount: number of unresolved findings

Workflow input:
{{input}}

Correlate the SonarQube findings with the source excerpts. Never invent findings.
For every finding, copy the relevant code lines verbatim, with their line numbers, so the next stage can work from your findings alone.`
    }),
    agentStep("fixer", fixer, {
      inline: true,
      input: `Scanner findings (each contains a file path, line numbers and a code excerpt):
{{nodes.scanner.content}}

You do not receive the original source input. Use only the file paths, line numbers and code excerpts in the findings above.
Propose a minimal, safe unified diff for each finding whose excerpt is sufficient, and say so when an excerpt is not sufficient.
Do not apply changes. Do not claim tests passed.`
    }),
    outputStep("output")
  ]
});
