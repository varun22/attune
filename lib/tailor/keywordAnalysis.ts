/**
 * lib/tailor/keywordAnalysis.ts — Deterministic keyword classification.
 *
 * After a tailoring run, classifies the JD's relevant keywords into three
 * buckets and a coverage score by comparing the ORIGINAL base resume text
 * against the FINAL tailored resume text.
 *
 * ## Design invariants (CLAUDE.md)
 *
 * - Pure, side-effect-free. No I/O, no logging.
 * - Resume content MUST NOT be logged — this module never calls console.*
 *   with resume text.
 * - Classification is deterministic and server-side — NOT self-reported by the
 *   model. The model's keyword output is only the candidate list; the actual
 *   bucket assignment is computed here from the real resume text.
 * - No `any` without justifying comment.
 *
 * ## Matching rules
 *
 * - Case-insensitive.
 * - A keyword "matches" a text if it appears with word boundaries — not as a
 *   substring of a larger word. Uses lookbehind/lookahead on alphanumeric
 *   characters rather than `\b` so keywords containing non-word chars (C++,
 *   C#, .NET, Node.js) are handled correctly.
 * - Multi-word keywords (e.g. "machine learning") match across whitespace/
 *   newlines by collapsing internal whitespace to `\s+`.
 * - Incoming keyword list is de-duplicated case-insensitively, preserving the
 *   first-seen original casing for display.
 */

import type { KeywordAnalysis } from "@/lib/types";

// ---------------------------------------------------------------------------
// LaTeX → plain-text helper
// ---------------------------------------------------------------------------

/**
 * stripLatex — convert a LaTeX source string to approximate plain text for
 * keyword matching.
 *
 * This is deliberately crude and SAFE: it removes LaTeX markup enough that
 * keywords can match against the natural-language content, without trying to
 * understand the full LaTeX grammar (which would be complex and brittle).
 *
 * Steps:
 *  1. Remove LaTeX comment lines (% ... to end of line). A comment starts with
 *     a bare `%` (not preceded by a backslash).
 *  2. Remove `\command{...}` — replace with the brace contents (preserves the
 *     text inside the argument, drops the command name).
 *  3. Remove standalone `\command` tokens (backslash + word chars, no braces).
 *  4. Drop remaining curly braces.
 *  5. Collapse runs of whitespace to single spaces and trim.
 *
 * The goal is natural-language text the keywords can match against. Perfect
 * semantic reconstruction is explicitly NOT the goal — false positives from
 * over-stripping are harmless (missed matches); false negatives from
 * under-stripping are also low risk given the crude matching approach.
 *
 * @param latex  LaTeX source string (may be empty).
 * @returns      Approximate plain-text representation.
 */
export function stripLatex(latex: string): string {
  let text = latex;

  // Step 1: Remove comment lines — bare % (not preceded by \) to end of line.
  // Use a regex that handles the non-backslash-preceded % as a line comment.
  // We replace `%...` to end-of-line (but not `\%` which is a literal %).
  text = text.replace(/(?<!\\)%[^\n]*/g, "");

  // Step 2: Replace \command{content} with just the content (recursively by
  // iterating until stable — handles nested braces like \textbf{\emph{text}}).
  // We repeat this replacement until no more changes occur (handles nesting up
  // to a reasonable depth; for keyword-matching purposes this is sufficient).
  let prev = "";
  while (prev !== text) {
    prev = text;
    // Replace `\word{...}` — the content inside braces is kept.
    // Non-greedy match so it stops at the first `}`.
    text = text.replace(/\\[A-Za-z@]+\{([^{}]*)\}/g, "$1");
  }

  // Step 3: Remove standalone \command tokens (backslash + word chars),
  // including starred variants like \command*.
  text = text.replace(/\\[A-Za-z@]+\*?\s*/g, " ");

  // Step 4: Drop remaining curly braces.
  text = text.replace(/[{}]/g, " ");

  // Step 5: Collapse whitespace and trim.
  text = text.replace(/\s+/g, " ").trim();

  return text;
}

// ---------------------------------------------------------------------------
// Keyword matching helpers
// ---------------------------------------------------------------------------

/**
 * escapeRegexMeta — escape regex metacharacters in a string so it can be
 * used as a literal pattern inside a RegExp.
 *
 * Handles all standard metacharacters including `+`, `#`, `.`, `*`, `?`, `(`,
 * `)`, `[`, `]`, `{`, `}`, `^`, `$`, `|`, `\` — covers keywords like "C++",
 * "C#", ".NET", "Node.js".
 */
function escapeRegexMeta(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * buildKeywordRegex — build a case-insensitive regex for matching a keyword
 * against plain text with word boundaries.
 *
 * Uses lookbehind `(?<![A-Za-z0-9])` and lookahead `(?![A-Za-z0-9])` rather
 * than `\b` because `\b` is unreliable for keywords that end with non-word
 * characters (e.g. "C++" — `\b` after `+` is ambiguous).
 *
 * Multi-word keywords have their internal whitespace replaced with `\s+` so
 * "machine learning" matches across a line break.
 */
function buildKeywordRegex(keyword: string): RegExp {
  // Split on whitespace sequences and escape each token individually.
  const tokens = keyword.trim().split(/\s+/).map(escapeRegexMeta);
  // Rejoin with \s+ to allow matching across whitespace (including newlines).
  const pattern = tokens.join("\\s+");
  return new RegExp(`(?<![A-Za-z0-9])${pattern}(?![A-Za-z0-9])`, "i");
}

/**
 * keywordMatches — return true when `keyword` appears in `text` with word
 * boundaries (not as a substring of a larger word).
 */
function keywordMatches(keyword: string, text: string): boolean {
  return buildKeywordRegex(keyword).test(text);
}

// ---------------------------------------------------------------------------
// De-duplication
// ---------------------------------------------------------------------------

/**
 * deduplicateKeywords — remove duplicates from a keyword list
 * case-insensitively, preserving the first-seen original casing for display.
 *
 * @param keywords  Raw keyword list (may contain duplicates).
 * @returns         De-duplicated list in first-seen order.
 */
function deduplicateKeywords(keywords: string[]): string[] {
  const seen = new Map<string, string>(); // lower → original
  for (const kw of keywords) {
    const lower = kw.toLowerCase();
    if (!seen.has(lower)) {
      seen.set(lower, kw);
    }
  }
  return Array.from(seen.values());
}

// ---------------------------------------------------------------------------
// Main export
// ---------------------------------------------------------------------------

/**
 * analyzeKeywords — classify JD keywords into three buckets and compute a
 * coverage score after a tailoring run.
 *
 * @param jdKeywords          Flat list of relevant JD keywords from the model.
 * @param baseResumeText      Original resume as plain text (LaTeX stripped via
 *                            stripLatex before calling this function).
 * @param tailoredResumeText  Final tailored resume as plain text (same).
 * @returns                   KeywordAnalysis with three buckets and a score.
 *
 * ## Classification logic
 *
 * For each de-duplicated keyword:
 *   - If it matches `baseResumeText` → `alreadyPresent`
 *     (base presence wins — even if also in tailored, it's not a "new" gain).
 *   - Else if it matches `tailoredResumeText` → `integrated`
 *     (newly introduced by the tailoring pass).
 *   - Else → `missing` (still absent after tailoring).
 *
 * Score = round(100 × (integrated + alreadyPresent) / total). 0 when total=0.
 */
export function analyzeKeywords(
  jdKeywords: string[],
  baseResumeText: string,
  tailoredResumeText: string,
): KeywordAnalysis {
  const deduped = deduplicateKeywords(jdKeywords);
  const total = deduped.length;

  if (total === 0) {
    return { integrated: [], alreadyPresent: [], missing: [], score: 0 };
  }

  const integrated: string[] = [];
  const alreadyPresent: string[] = [];
  const missing: string[] = [];

  for (const kw of deduped) {
    if (keywordMatches(kw, baseResumeText)) {
      alreadyPresent.push(kw);
    } else if (keywordMatches(kw, tailoredResumeText)) {
      integrated.push(kw);
    } else {
      missing.push(kw);
    }
  }

  const covered = integrated.length + alreadyPresent.length;
  const score = Math.round((100 * covered) / total);

  return { integrated, alreadyPresent, missing, score };
}
