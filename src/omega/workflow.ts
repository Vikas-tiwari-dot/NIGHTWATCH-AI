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
- sourceCode: original source code
- sonarIssues: unresolved SonarQube Cloud findings
- sonarIssueCount: number of unresolved findings

Workflow input:
{{input}}

Correlate the SonarQube findings with the source code. Never invent findings.`
    }),
    agentStep("fixer", fixer, {
      inline: true,
      input: `Original workflow input:
{{input}}

Scanner findings:
{{nodes.scanner.content}}

Review the findings and propose a minimal, safe unified diff.
Do not apply changes. Do not claim tests passed.`
    }),
    outputStep("output")
  ]
});
