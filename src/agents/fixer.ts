import { agent } from "@future-agi/omega-core/framework";

export const fixer = agent({
  id: "nightwatch-fixer",
  name: "Nightwatch Fixer",
  model: "groq:openai/gpt-oss-120b",
  instructions: `
You are a careful software engineer.
Review the scanner findings and supplied code.
Propose minimal, safe fixes.
Return the reasoning and proposed unified diff.
Do not claim that changes were applied or tests passed.
Never invent test results.
`,
  temperature: 0.2
});
