/**
 * tests/components/onboarding.test.ts
 *
 * Unit tests for the pure visibility predicate behind the first-run welcome
 * hero. The predicate decides whether OnboardingHero renders on the dashboard.
 * Kept pure (no DOM, no fetch) so it's testable in isolation.
 */

import { describe, it, expect } from "vitest";
import {
  shouldShowOnboarding,
  type OnboardingVisibilityArgs,
} from "@/components/OnboardingHero";

// A brand-new user: both fetches resolved without error, no data, not dismissed.
const NEW_USER: OnboardingVisibilityArgs = {
  basesLoading: false,
  historyLoading: false,
  basesError: null,
  historyError: null,
  baseResumeCount: 0,
  tailoringCount: 0,
  dismissed: false,
};

describe("shouldShowOnboarding", () => {
  it("shows for a brand-new user (all empty, resolved, not dismissed)", () => {
    expect(shouldShowOnboarding(NEW_USER)).toBe(true);
  });

  it("stays hidden while base resumes are still loading", () => {
    expect(shouldShowOnboarding({ ...NEW_USER, basesLoading: true })).toBe(false);
  });

  it("stays hidden while history is still loading", () => {
    expect(shouldShowOnboarding({ ...NEW_USER, historyLoading: true })).toBe(false);
  });

  it("stays hidden on a base-resumes fetch error", () => {
    expect(shouldShowOnboarding({ ...NEW_USER, basesError: "boom" })).toBe(false);
  });

  it("stays hidden on a history fetch error", () => {
    expect(shouldShowOnboarding({ ...NEW_USER, historyError: "boom" })).toBe(false);
  });

  it("stays hidden when the user already has a base resume", () => {
    expect(shouldShowOnboarding({ ...NEW_USER, baseResumeCount: 1 })).toBe(false);
  });

  it("stays hidden when the user already has a tailoring", () => {
    expect(shouldShowOnboarding({ ...NEW_USER, tailoringCount: 1 })).toBe(false);
  });

  it("stays hidden once dismissed", () => {
    expect(shouldShowOnboarding({ ...NEW_USER, dismissed: true })).toBe(false);
  });
});
