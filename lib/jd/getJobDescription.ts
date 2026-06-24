/**
 * lib/jd/getJobDescription.ts — JD acquisition boundary (PLAN.md §3, D4).
 *
 * ## Purpose
 *
 * This module is the v2 URL seam: it isolates all job-description acquisition
 * logic so that the orchestration route (`app/api/tailor/route.ts`) never has
 * to know whether the JD came from a text paste or a URL fetch.
 *
 * v1: text-only. The function cleans excess whitespace and caps to the same
 * ceiling used by the prompt builder (JD_CHAR_CAP). That constant is exported
 * from lib/tailor/prompt.ts and re-exported here so callers have a single
 * import point without duplicating the value.
 *
 * v2 stub: the URL branch throws NotImplementedError. When URL ingestion is
 * built (its own milestone), only this file and its tests change — the
 * orchestration route is untouched.
 *
 * ## Privacy invariants
 *
 * - No JD content is written to logs or analytics.
 * - The text branch is a pure function (no I/O, no side effects).
 *
 * @module lib/jd/getJobDescription
 */

import type { GetJobDescriptionInput } from "@/lib/types";
import { JD_CHAR_CAP } from "@/lib/tailor/prompt";

// Re-export the cap so callers can reference it from this module boundary
// without importing lib/tailor/prompt.ts directly.
export { JD_CHAR_CAP };

// ---------------------------------------------------------------------------
// Error types
// ---------------------------------------------------------------------------

/**
 * NotImplementedError — thrown when the v2 URL ingestion branch is called.
 *
 * Using a distinct error class (not a generic Error) allows the route handler
 * to distinguish a "feature not yet available" failure from an infrastructure
 * or validation error and return an appropriate 4xx.
 */
export class NotImplementedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NotImplementedError";
  }
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * getJobDescription — normalise a GetJobDescriptionInput into a clean string.
 *
 * ### v1 text path
 *   - Collapses all runs of whitespace (spaces, tabs, newlines) to a single space.
 *   - Trims leading and trailing whitespace.
 *   - Truncates at a word boundary near JD_CHAR_CAP to stay inside the token
 *     ceiling used by the model prompt (shared constant — not duplicated).
 *   - Returns the cleaned string. Returns an empty string if the input is blank.
 *
 * ### v2 URL path (stub)
 *   - Throws NotImplementedError immediately. No network calls are made.
 *   - When implemented, this branch will fetch the URL, extract prose text,
 *     and apply the same cleaning/capping logic as the text branch.
 *
 * @param input  GetJobDescriptionInput discriminated union.
 * @returns      Promise<string> — the cleaned, capped JD text.
 * @throws       NotImplementedError if input.type === "url" (v2 stub).
 */
export async function getJobDescription(
  input: GetJobDescriptionInput,
): Promise<string> {
  if (input.type === "url") {
    // v2 stub — URL ingestion is not implemented in v1.
    // When this is built, it will fetch the URL, extract prose text, and apply
    // the same cleaning/capping logic as the text branch below.
    throw new NotImplementedError(
      "URL job description ingestion is not supported in v1. " +
        "Provide the job description as plain text instead.",
    );
  }

  // v1 text path: clean and cap.
  return cleanAndCapJd(input.content);
}

// ---------------------------------------------------------------------------
// Internal helpers (exported for unit testing without the discriminated union)
// ---------------------------------------------------------------------------

/**
 * cleanAndCapJd — collapse whitespace, trim, and truncate at a word boundary.
 *
 * Exported for direct unit-test access. Not part of the public module surface
 * intended for callers outside lib/jd/.
 */
export function cleanAndCapJd(raw: string): string {
  // Collapse all whitespace runs (spaces, tabs, \n, \r) to single spaces.
  const cleaned = raw.replace(/\s+/g, " ").trim();
  return capAtWordBoundary(cleaned, JD_CHAR_CAP);
}

/**
 * capAtWordBoundary — truncate `text` to at most `cap` characters, preferring
 * to break at the last space before the cap so we do not cut mid-word.
 *
 * Appends " [truncated]" when truncation occurs, matching the behaviour of
 * the prompt builder's internal cleanJobDescription() for consistency.
 *
 * Exported for unit testing.
 */
export function capAtWordBoundary(text: string, cap: number): string {
  if (text.length <= cap) return text;
  const slice = text.slice(0, cap);
  const lastSpace = slice.lastIndexOf(" ");
  // Only snap to a word boundary if the space is within the last 20 % of the cap.
  if (lastSpace > cap * 0.8) {
    return slice.slice(0, lastSpace) + " [truncated]";
  }
  return slice + " [truncated]";
}
