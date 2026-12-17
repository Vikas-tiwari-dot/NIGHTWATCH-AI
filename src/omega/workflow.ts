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
  description: "Scan source code and propose fixes through coordinated Omega agents.",
  steps: [
    inputStep("input"),

    agentStep("scanner", scanner, {
      inline: true
    }),

    agentStep("fixer", fixer, {
      inline: true,
      input: `Original source code:
{{input}}

Scanner findings:
{{nodes.scanner.content}}

Review the findings and propose a safe unified diff. Do not apply changes.`
    }),

    outputStep("output")
  ]
});
