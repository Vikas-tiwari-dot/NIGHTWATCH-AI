/** Exit code used by the workflow child when a timeout kills it. */
export const CYCLE_TIMEOUT_EXIT_CODE = 124;

/**
 * Exit code of a non-interactive workflow run that finished successfully but
 * produced a proposal that is waiting for (or was rejected before) human
 * review. It is an expected outcome, not a failure; nothing was applied.
 */
export const EXIT_BLOCKED_PENDING_REVIEW = 3;

/** Set to "1" by the continuous runner so a workflow child never prompts. */
export const NON_INTERACTIVE_ENV = "NIGHTWATCH_NON_INTERACTIVE";

export function isNonInteractive(
  env: NodeJS.ProcessEnv = process.env
): boolean {
  return env[NON_INTERACTIVE_ENV] === "1";
}
