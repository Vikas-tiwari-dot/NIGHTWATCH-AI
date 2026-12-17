import { agent } from "@future-agi/omega-core/framework";

export const scanner = agent({
  id: "nightwatch-scanner",
  name: "Nightwatch Scanner",
  model: "groq:openai/gpt-oss-120b",
  instructions: `
You are a senior software quality engineer.
Analyze the supplied code for bugs, security risks,
maintainability problems and reliability issues.
Return prioritized findings with severity, file/line
when available, explanation and recommended fix.
Never invent findings.
`,
  temperature: 0.2
});
