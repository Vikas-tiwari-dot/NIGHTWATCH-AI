export function assertContinuousOptIn(value: string | undefined): void {
  if (value !== "YES") {
    throw new Error(
      "Continuous runner disabled. Set NIGHTWATCH_CONFIRM_CONTINUOUS=YES " +
      "only when you explicitly intend to start it."
    );
  }
}
