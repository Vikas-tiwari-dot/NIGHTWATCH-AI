export interface ProposalGuardResult {
  safe: boolean;
  findings: string[];
}

export function guardProposal(
  proposal: string,
  sourceContext: string
): ProposalGuardResult {
  const findings: string[] = [];

  const claimsProcessLoadEnvFileUnsupported =
    /process\.loadEnvFile[\s\S]{0,100}(not|isn't|is not)[\s\S]{0,40}(supported|available|node\.js api)/i
      .test(proposal);

  const contextConfirmsProcessLoadEnvFile =
    /process\.loadEnvFile[\s\S]{0,100}(function|available|supported)/i
      .test(sourceContext);

  if (
    claimsProcessLoadEnvFileUnsupported &&
    contextConfirmsProcessLoadEnvFile
  ) {
    findings.push(
      "Proposal contradicts verified source context: process.loadEnvFile is available."
    );
  }

  return {
    safe: findings.length === 0,
    findings
  };
}
