import { describe, expect, it } from "vitest";
import { assertContinuousOptIn } from "../src/continuous-runner-guard.js";

describe("continuous runner opt-in guard", () => {
  it("rejects when the confirmation variable is missing", () => {
    expect(() => assertContinuousOptIn(undefined)).toThrow(
      "Continuous runner disabled"
    );
  });

  it("rejects values other than the exact confirmation", () => {
    for (const value of ["", "yes", "true", "1", "NO"]) {
      expect(() => assertContinuousOptIn(value)).toThrow(
        "Continuous runner disabled"
      );
    }
  });

  it("accepts only the exact YES confirmation", () => {
    expect(() => assertContinuousOptIn("YES")).not.toThrow();
  });
});
