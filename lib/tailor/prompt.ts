/**
 * lib/tailor/prompt.ts - Model prompt builder (M4, Invariants 5.3 / 5.5).
 *
 * ## Responsibilities
 *
 * This module produces the exact string sent to the language model. It embeds:
 *   1. The no-fabrication rule (INVARIANT 5.5): the model must NEVER invent
 *      experience, employers, skills, dates, or numbers. It rephrases and
 *      re-emphasises real content only.
 *   2. The immutability instruction (INVARIANT 5.3): sentinel tokens
 *      (SENTINEL + 'B' for backslash, SENTINEL + 'E' for the sentinel itself)
 *      that appear inside span text are LaTeX markup proxies -- they must be
 *      reproduced exactly as-is in the output.
 *   3. The exact output schema (XML tags) so the parser can extract results.
 *   4. The job description (cleaned and capped) so the model can target it.
 *   5. The encoded spans (id -> encoded text) for the model to rewrite.
 *   6. (M4) Keyword targeting rules: weave JD keywords into EXPERIENCE/PROJECT
 *      spans; touch SKILLS only occasionally when genuinely warranted; NEVER
 *      delete existing skills/keywords from the SKILLS section.
 *   7. (M4) Length control: optional sourceIsOnePage + targetLength parameters
 *      thread into the prompt to guide wording density (tighten or expand).
 *
 * ## Design constraints
 *
 * - Pure function: no I/O, no side effects, fully testable offline.
 * - The spans passed here MUST already be encoded (via encode() from
 *   lib/latex/encode.ts). This function does not call encode() itself --
 *   that is the caller's responsibility, making the encode->prompt->parse
 *   cycle explicit and auditable.
 * - No resume content in logs -- this function does not log anything.
 * - JD is cleaned (collapse whitespace) and capped at JD_CHAR_CAP characters
 *   before being embedded in the prompt to bound token usage.
 */

import { SENTINEL, BKSL_TOKEN, ESC_TOKEN } from "@/lib/latex/encode";

// Maximum characters of a compile log to embed in the repair prompt.
// The log is trusted (same server trust boundary as the resume) but we cap it
// to avoid runaway token usage. 3000 chars is ample for typical Tectonic logs.
const REPAIR_LOG_CAP = 3000;

/**
 * JD_CHAR_CAP — maximum character count for a job description embedded in the
 * prompt OR processed by lib/jd/getJobDescription.ts.
 *
 * Exported so the JD boundary module can share the same ceiling without
 * duplicating the constant. Do not redefine this anywhere else.
 */
export const JD_CHAR_CAP = 6000;

/**
 * cleanJobDescription - strip excess whitespace from a JD string and truncate
 * it to JD_CHAR_CAP characters. Does not log the content.
 *
 * @param jd  Raw job description text.
 * @returns   Cleaned and capped JD string.
 */
function cleanJobDescription(jd: string): string {
  // Collapse runs of whitespace to single spaces, then trim.
  const cleaned = jd.replace(/\s+/g, " ").trim();
  if (cleaned.length <= JD_CHAR_CAP) return cleaned;
  // Truncate at a word boundary near the cap.
  const truncated = cleaned.slice(0, JD_CHAR_CAP);
  const lastSpace = truncated.lastIndexOf(" ");
  return lastSpace > JD_CHAR_CAP * 0.8
    ? truncated.slice(0, lastSpace) + " [truncated]"
    : truncated + " [truncated]";
}

/**
 * EncodedSpan - a span ready to embed in the prompt.
 * `id` is the stable token (e.g. "S1").
 * `encodedText` is the span text AFTER encode() has been applied.
 */
export interface EncodedSpan {
  id: string;
  encodedText: string;
}

/**
 * LengthOptions — (M4) optional length-control parameters threaded into prompts.
 *
 * `sourceIsOnePage` — true when the user says the current resume is one page.
 *                     Used to contextualise the model's decisions about density.
 * `targetLength`    — desired output length:
 *                     "one-page"  → instruct the model to tighten prose so the
 *                                   resume stays/fits on one page.
 *                     "longer"    → instruct the model to expand prose slightly
 *                                   to fill a multi-page layout.
 *                     undefined   → no length instruction (default behaviour).
 *
 * The model can ONLY affect length through wording — it must never add or
 * remove LaTeX structure, sections, or environment commands.
 */
export interface LengthOptions {
  sourceIsOnePage?: boolean;
  targetLength?: "one-page" | "longer";
}

/**
 * buildLengthInstruction — produce the optional length-control section text.
 *
 * Returns the instruction block string when `targetLength` is set, or an
 * empty string when length control is not requested (so callers can spread
 * conditionally without injecting blank lines).
 *
 * The model can ONLY affect length through wording — it must never add or
 * remove LaTeX structure, sections, or environment commands.
 *
 * @internal
 */
function buildLengthInstruction(opts?: LengthOptions): string {
  if (!opts?.targetLength) return "";

  const { sourceIsOnePage, targetLength } = opts;

  const sourceContext = sourceIsOnePage !== undefined
    ? `The current resume is ${sourceIsOnePage ? "ONE page" : "MORE THAN ONE page"}.`
    : "";

  if (targetLength === "one-page") {
    return [
      "## LENGTH INSTRUCTION",
      "",
      ...(sourceContext ? [sourceContext, ""] : []),
      "The output resume MUST fit on ONE page.",
      "To achieve this, tighten the prose in your rewrites:",
      "- Use more concise phrasing — remove filler words and redundant qualifiers.",
      "- Prefer shorter, punchier sentences over long descriptive ones.",
      "- Prioritise the most impactful achievements; condense or combine minor points.",
      "You may ONLY affect length through wording. NEVER remove LaTeX structure, sections, items, or commands.",
    ].join("\n");
  }

  // targetLength === "longer"
  return [
    "## LENGTH INSTRUCTION",
    "",
    ...(sourceContext ? [sourceContext, ""] : []),
    "The output resume should span MORE THAN ONE page.",
    "To achieve this, expand the prose in your rewrites:",
    "- Elaborate on key achievements with concrete details, metrics, or context.",
    "- Expand concise bullet points into fuller descriptions where it adds value.",
    "- Use richer, more descriptive language — but only to describe real content.",
    "You may ONLY affect length through wording. NEVER add new LaTeX structure, sections, items, or commands.",
  ].join("\n");
}

/**
 * buildSpanPrompt - construct the model prompt for the primary span-substitution
 * path (D1). Returns the complete prompt string.
 *
 * The model is instructed to:
 *   1. NEVER fabricate -- rephrase/re-emphasise real content only.
 *   2. Treat sentinel tokens as literal markup (immutability instruction).
 *   3. Return results in the exact tag-delimited schema.
 *   4. Keep rewrites concise and targeted to the job description.
 *   5. (M4) Weave JD keywords into EXPERIENCE and PROJECT spans; touch SKILLS
 *      only occasionally; NEVER delete existing skills/keywords from SKILLS.
 *   6. (M4) Tighten or expand PROSE based on optional length control parameters.
 *
 * @param encodedSpans   Array of { id, encodedText } -- spans already encoded.
 * @param jobDescription Raw job description text (cleaned inside this function).
 * @param lengthOptions  Optional length-control parameters (M4).
 * @returns              The complete prompt string to send to the model.
 */
export function buildSpanPrompt(
  encodedSpans: EncodedSpan[],
  jobDescription: string,
  lengthOptions?: LengthOptions,
): string {
  const cleanedJD = cleanJobDescription(jobDescription);

  // Build the span map section: one entry per span.
  const spanMap = encodedSpans
    .map(({ id, encodedText }) => `${id}: ${encodedText}`)
    .join("\n");

  // Build the example output section for clarity.
  const exampleSpanIds = encodedSpans.slice(0, 2).map((s) => s.id);
  const exampleOutput = exampleSpanIds.length > 0
    ? exampleSpanIds
        .map((id) => `<span id="${id}">rewritten text for ${id}</span>`)
        .join("\n")
    : '<span id="S1">rewritten text for S1</span>';

  // Build the optional length instruction block.
  const lengthInstruction = buildLengthInstruction(lengthOptions);

  const lines: string[] = [
    "You are a professional resume writer. Your task is to rewrite the resume text spans below to better target the provided job description.",
    "",
    "## CRITICAL RULES -- READ CAREFULLY",
    "",
    "### Rule 1: NO FABRICATION (non-negotiable)",
    "You MUST NOT invent, add, or imply any experience, employer, job title, skill, technology, date, number, GPA, achievement, or metric that does not already appear in the original span text. Your only permitted actions are:",
    "- Rephrase existing content to align with the job description's language and priorities.",
    "- Re-emphasise achievements or skills that are already present.",
    "- Use keywords from the job description where they accurately describe the existing content.",
    "",
    "Violating this rule makes the resume dishonest. Do not do it.",
    "",
    "### Rule 2: KEYWORD TARGETING STRATEGY",
    "Weave JD-relevant keywords naturally into EXPERIENCE and PROJECT spans where they accurately describe the existing work.",
    "For spans that belong to a SKILLS section:",
    "- You may add a genuinely relevant skill only if it is clearly supported by the rest of the resume content.",
    "- You MUST NEVER remove or delete any existing skill or keyword that is already present in a SKILLS span.",
    "- Only touch SKILLS spans occasionally — when a specific addition is clearly warranted. When in doubt, leave SKILLS spans unchanged.",
    "",
    "### Rule 3: KEYWORD SELECTION (for the <keywords> output)",
    "The <keywords> output must list 8-15 specific, high-signal terms from the job description that your rewrites actually target.",
    "Prefer concrete technical skills, tools, and domain terms over generic adjectives (e.g. prefer 'Kubernetes' over 'excellent').",
    "Only include a keyword if at least one span rewrite meaningfully targets it OR if it already appears in the original span text.",
    "",
    "### Rule 4: SENTINEL TOKEN IMMUTABILITY (structural, not optional)",
    `Some span texts contain special 2-character marker sequences that encode LaTeX structure.`,
    `Each marker is the character "${SENTINEL}" (a single special glyph) followed by exactly one letter.`,
    `The two markers you may encounter are:`,
    `  "${BKSL_TOKEN}"  -- represents a LaTeX backslash (\\), do NOT alter it`,
    `  "${ESC_TOKEN}"   -- represents the marker character itself, do NOT alter it`,
    "",
    `Wherever you see the character "${SENTINEL}" followed by a single letter, reproduce BOTH characters`,
    "exactly and never alter, remove, reorder, or add them. These markers are not prose --",
    "they are structural placeholders for LaTeX commands. Altering them WILL break the document.",
    "",
    "### Rule 5: NEVER TYPE A BACKSLASH — WRITE SPECIAL CHARACTERS AS PLAIN TEXT",
    "Every real LaTeX backslash in the text has ALREADY been replaced by the markers in Rule 4.",
    "You must therefore NEVER type a backslash character (\\) yourself, for any reason.",
    "Write special characters as ordinary literal characters — the system escapes them",
    "automatically AFTER you respond. Do NOT add a backslash before any of them:",
    "  & : write a plain & (e.g. R&D, NOT R\\&D)",
    "  % : write a plain % (e.g. 50%, NOT 50\\%)",
    "  # : write a plain # (NOT \\#)",
    "  $ : write a plain $ (NOT \\$)",
    "  _ : write a plain _ (NOT \\_)",
    "Adding your own backslash WILL corrupt the document. Leave ALL escaping to the system.",
    "",
    "You MUST NOT introduce any new LaTeX commands (e.g. \\textbf{}, \\emph{}, \\textit{}) that",
    "are NOT already present in the original span text. Rewrite prose only — do not add markup.",
    "",
    "### Rule 6: LINE LENGTH DISCIPLINE (prevents text running off the page)",
    "The original resume already fits the page. A rewritten span MUST NOT be materially longer",
    "than the original span it replaces — doing so risks text overflowing the right margin and",
    "being cut off in the compiled PDF.",
    "- Your rewrite for each span must be no longer than the original span's character count.",
    "  A few characters over is acceptable; exceeding the original by more than ~10% is NOT.",
    "- Shorter rewrites are always fine. Longer is a layout risk.",
    "- NEVER add extra clauses, parenthetical phrases, or lists of additional items that make",
    "  a line materially longer than the original. Tighten the phrasing instead.",
    "- If you cannot improve a span without making it longer, leave it unchanged.",
    "",
    "### Rule 7: OUTPUT FORMAT (exact tags required)",
    "You MUST return your response in EXACTLY this format -- no prose before <spans>, no extra text after </keywords>:",
    "",
    "<spans>",
    '<span id="ID">rewritten text</span>',
    "[one <span>...</span> entry for EVERY id you received, in any order]",
    "</spans>",
    "<keywords>keyword one, keyword two, keyword three, keyword four, keyword five</keywords>",
    "",
    "- Every id you received MUST appear exactly once in the output.",
    "- The <span> closing tag is </span> -- do NOT omit it or truncate it.",
    "- The </spans> closing tag MUST appear after all span entries.",
    "- The <keywords> block MUST appear after </spans> and MUST have a </keywords> closing tag.",
    "- Keywords are a comma-separated list of 8-15 specific skills/tools/terms from the JD that your rewrites target or that already appear in the resume.",
    "- Do NOT nest tags or add XML attributes other than id=\"...\" on <span>.",
    "",
    ...(lengthInstruction ? ["---", "", lengthInstruction, ""] : []),
    "---",
    "",
    "## JOB DESCRIPTION",
    "",
    cleanedJD,
    "",
    "---",
    "",
    "## RESUME TEXT SPANS TO REWRITE",
    "",
    "Each line is: SPAN_ID: original text",
    spanMap,
    "",
    "---",
    "",
    "## YOUR OUTPUT",
    "",
    "Return ONLY the tag-delimited output. Example structure (do not copy content, only the structure):",
    "<spans>",
    exampleOutput,
    "</spans>",
    "<keywords>example keyword, another keyword</keywords>",
  ];

  return lines.join("\n");
}

/**
 * buildLatexPrompt - construct the model prompt for the tier-2 full-body
 * fallback path. Used when extractSpans() returned usedFallback:true.
 *
 * The model receives the entire encoded document body and must return it
 * rewritten inside <latex>...</latex> tags.
 *
 * The same no-fabrication, keyword-targeting, and immutability rules apply.
 *
 * @param encodedBody    Full LaTeX body, already encoded with encode().
 * @param jobDescription Raw job description text (cleaned inside this function).
 * @param lengthOptions  Optional length-control parameters (M4).
 * @returns              The complete prompt string.
 */
export function buildLatexPrompt(
  encodedBody: string,
  jobDescription: string,
  lengthOptions?: LengthOptions,
): string {
  const cleanedJD = cleanJobDescription(jobDescription);

  // Build the optional length instruction block.
  const lengthInstruction = buildLengthInstruction(lengthOptions);

  const lines: string[] = [
    "You are a professional resume writer. Your task is to rewrite the LaTeX resume body below to better target the provided job description.",
    "",
    "## CRITICAL RULES -- READ CAREFULLY",
    "",
    "### Rule 1: NO FABRICATION (non-negotiable)",
    "You MUST NOT invent, add, or imply any experience, employer, job title, skill, technology, date, number, GPA, achievement, or metric that does not already appear in the original text. Your only permitted actions are:",
    "- Rephrase existing content to align with the job description's language and priorities.",
    "- Re-emphasise achievements or skills that are already present.",
    "- Use keywords from the job description where they accurately describe the existing content.",
    "",
    "Violating this rule makes the resume dishonest. Do not do it.",
    "",
    "### Rule 2: KEYWORD TARGETING STRATEGY",
    "Weave JD-relevant keywords naturally into EXPERIENCE and PROJECT sections where they accurately describe the existing work.",
    "For SKILLS sections:",
    "- You may add a genuinely relevant skill only if it is clearly supported by the rest of the resume content.",
    "- You MUST NEVER remove or delete any existing skill or keyword from the SKILLS section.",
    "- Only modify SKILLS content occasionally — when a specific addition is clearly warranted. When in doubt, leave the SKILLS section unchanged.",
    "",
    "### Rule 3: KEYWORD SELECTION (for the <keywords> output)",
    "The <keywords> output must list 8-15 specific, high-signal terms from the job description that your rewrites actually target.",
    "Prefer concrete technical skills, tools, and domain terms over generic adjectives.",
    "Only include a keyword if at least one rewrite in the document meaningfully targets it OR if it already appears in the original resume text.",
    "",
    "### Rule 4: SENTINEL TOKEN IMMUTABILITY (structural, not optional)",
    `The document text contains special 2-character marker sequences that encode LaTeX structure.`,
    `Each marker is the character "${SENTINEL}" (a single special glyph) followed by exactly one letter.`,
    `The two markers you may encounter are:`,
    `  "${BKSL_TOKEN}"  -- represents a LaTeX backslash (\\), do NOT alter it`,
    `  "${ESC_TOKEN}"   -- represents the marker character itself, do NOT alter it`,
    "",
    `Wherever you see the character "${SENTINEL}" followed by a single letter, reproduce BOTH characters`,
    "exactly and never alter, remove, reorder, or add them. LaTeX structure depends on these markers.",
    "Altering them WILL break the document.",
    "",
    "### Rule 5: NEVER TYPE A BACKSLASH — WRITE SPECIAL CHARACTERS AS PLAIN TEXT",
    "Every real LaTeX backslash in the document has ALREADY been replaced by the markers in Rule 4.",
    "You must therefore NEVER type a backslash character (\\) yourself, for any reason.",
    "Write special characters as ordinary literal characters — the system escapes them",
    "automatically AFTER you respond. Do NOT add a backslash before any of them:",
    "  & : write a plain & (e.g. R&D, NOT R\\&D)",
    "  % : write a plain % (e.g. 50%, NOT 50\\%)",
    "  # : write a plain # (NOT \\#)",
    "  $ : write a plain $ (NOT \\$)",
    "  _ : write a plain _ (NOT \\_)",
    "Adding your own backslash WILL corrupt the document. Leave ALL escaping to the system.",
    "",
    "### Rule 6: LATEX STRUCTURE IS IMMUTABLE",
    "You may ONLY rewrite natural-language text spans (the human-readable prose inside LaTeX commands). You MUST NOT:",
    "- Add, remove, or reorder LaTeX commands, environments, or braces.",
    "- Change any macro names, package options, or preamble content.",
    "- Alter \\section{}, \\resumeSubheading{}, or other structural commands.",
    "",
    "### Rule 7: LINE LENGTH DISCIPLINE (prevents text running off the page)",
    "The original resume already fits the page. Each rewritten prose span MUST NOT be materially",
    "longer than the original prose it replaces — doing so risks text overflowing the right margin",
    "and being cut off in the compiled PDF.",
    "- Keep each rewritten phrase approximately the same character count as the original.",
    "  A few characters over is acceptable; exceeding the original by more than ~10% is NOT.",
    "- Shorter rewrites are always fine. Longer is a layout risk.",
    "- NEVER add extra clauses, parenthetical phrases, or lists of additional items that make",
    "  a line materially longer. Tighten the phrasing instead.",
    "- If you cannot improve a passage without making it longer, leave it unchanged.",
    "",
    "### Rule 8: OUTPUT FORMAT (exact tags required)",
    "Return ONLY:",
    "",
    "<latex>",
    "[the complete rewritten document body -- all LaTeX structure preserved]",
    "</latex>",
    "<keywords>keyword one, keyword two, keyword three, keyword four, keyword five</keywords>",
    "",
    "- Do NOT add prose before <latex> or after </keywords>.",
    "- The </latex> closing tag MUST appear. The </keywords> closing tag MUST appear.",
    "",
    ...(lengthInstruction ? ["---", "", lengthInstruction, ""] : []),
    "---",
    "",
    "## JOB DESCRIPTION",
    "",
    cleanedJD,
    "",
    "---",
    "",
    "## RESUME BODY TO REWRITE",
    "",
    encodedBody,
    "",
    "---",
    "",
    "## YOUR OUTPUT",
  ];

  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Repair prompt (M6 Part A)
// ---------------------------------------------------------------------------

/**
 * RepairContext — the information needed to build a repair prompt.
 *
 * - `compileLog`      — the raw Tectonic compile error log. May contain file
 *                       paths or LaTeX internals but NO resume prose content
 *                       (the log echoes commands, not candidate text). Safe to
 *                       send to the model.
 * - `previousLatex`  — the LaTeX that failed to compile (encoded — same trust
 *                       boundary as the original resume).
 * - `path`           — which pipeline path produced the failing LaTeX. The
 *                       repair prompt schema must match the original path schema
 *                       so the provider can parse the repair output identically.
 *
 * For the span path: the model re-emits span text (same schema as the original
 * span prompt). For the body path: the model re-emits a full <latex> body.
 */
export interface RepairContext {
  compileLog: string;
  previousLatex: string; // the full LaTeX (encoded) that triggered the compile error
  path: "span" | "body";
  /** Span path only — the original encoded spans so the model has the originals. */
  encodedSpans?: EncodedSpan[];
  /** Span path only — the expected span ids. */
  spanIds?: string[];
  /** Body path only — the job description (cleaned again for context). */
  jobDescription?: string;
}

/**
 * buildRepairPrompt — build the repair prompt sent to the model after a compile
 * failure. The model receives:
 *   - The compile error log (capped at REPAIR_LOG_CAP chars).
 *   - The previously emitted LaTeX that triggered the error.
 *   - The same no-fabrication + sentinel immutability rules.
 *   - A schema matching the original path (spans or latex body).
 *
 * INVARIANT: the compile log is NEVER console.logged or returned in the HTTP
 * response — it is only sent to the model and embedded here. The prompt is not
 * logged by the caller either.
 *
 * @param ctx  RepairContext describing what failed and on which path.
 * @returns    The complete repair prompt string.
 */
export function buildRepairPrompt(ctx: RepairContext): string {
  const cappedLog = ctx.compileLog.length > REPAIR_LOG_CAP
    ? ctx.compileLog.slice(0, REPAIR_LOG_CAP) + "\n[log truncated]"
    : ctx.compileLog;

  if (ctx.path === "span") {
    const spans = ctx.encodedSpans ?? [];
    const ids = ctx.spanIds ?? spans.map((s) => s.id);
    const spanMap = spans.map(({ id, encodedText }) => `${id}: ${encodedText}`).join("\n");
    const exampleIds = ids.slice(0, 2);
    const exampleOutput = exampleIds.length > 0
      ? exampleIds.map((id) => `<span id="${id}">repaired text for ${id}</span>`).join("\n")
      : '<span id="S1">repaired text for S1</span>';

    return [
      "You are a professional resume writer fixing a LaTeX compile error.",
      "",
      "The previous set of text rewrites caused a LaTeX document to fail compilation.",
      "Below you will find the compile error log, the original spans, and the previously",
      "rewritten LaTeX. Your task is to produce new span rewrites that are compatible with",
      "the document structure and avoid the compilation error.",
      "",
      "## CRITICAL RULES (same as before — unchanged)",
      "",
      "### Rule 1: NO FABRICATION (non-negotiable)",
      "You MUST NOT invent, add, or imply any experience, employer, job title, skill,",
      "technology, date, number, GPA, achievement, or metric not already in the original.",
      "",
      "### Rule 2: SENTINEL TOKEN IMMUTABILITY",
      `Each marker is the character "${SENTINEL}" followed by exactly one letter.`,
      `  "${BKSL_TOKEN}"  -- represents a LaTeX backslash, do NOT alter it`,
      `  "${ESC_TOKEN}"   -- represents the marker character itself, do NOT alter it`,
      `Reproduce BOTH characters exactly wherever you see "${SENTINEL}" followed by a letter.`,
      "",
      "### Rule 3: NEVER TYPE A BACKSLASH — WRITE SPECIAL CHARACTERS AS PLAIN TEXT",
      "Every real LaTeX backslash has ALREADY been replaced by the markers in Rule 2.",
      "You must therefore NEVER type a backslash character (\\) yourself, for any reason.",
      "Write special characters as ordinary literal characters — the system escapes them",
      "automatically AFTER you respond. Do NOT add a backslash before any of them:",
      "  & : write a plain & (e.g. R&D, NOT R\\&D)",
      "  % : write a plain % (e.g. 50%, NOT 50\\%)",
      "  # : write a plain # (NOT \\#)",
      "  $ : write a plain $ (NOT \\$)",
      "  _ : write a plain _ (NOT \\_)",
      "Adding your own backslash WILL corrupt the document. Leave ALL escaping to the system.",
      "",
      "You MUST NOT introduce any new LaTeX commands (e.g. \\textbf{}, \\emph{}) that",
      "are NOT already present in the original span text. Rewrite prose only.",
      "",
      "### Rule 4: FIX THE COMPILE ERROR",
      "The compile error log is shown below. Read it carefully and adjust your span rewrites",
      "so that the resulting LaTeX will compile cleanly. Common fixes:",
      "- Escape special LaTeX characters in your rewritten text as described in Rule 3.",
      "- Avoid text that breaks LaTeX command arguments or environments.",
      "- Keep rewritten text concise — do not add prose that introduces new LaTeX syntax.",
      "",
      "### Rule 5: OUTPUT FORMAT (exact tags required)",
      "Return ONLY:",
      "",
      "<spans>",
      '<span id="ID">repaired text</span>',
      "[one <span>...</span> entry for EVERY id you received, in any order]",
      "</spans>",
      "<keywords>keyword one, keyword two, keyword three, keyword four, keyword five</keywords>",
      "",
      "---",
      "",
      "## COMPILE ERROR LOG",
      "",
      cappedLog,
      "",
      "---",
      "",
      "## ORIGINAL SPAN TEXTS (for reference)",
      "",
      spanMap,
      "",
      "---",
      "",
      "## YOUR OUTPUT",
      "",
      "Return ONLY the tag-delimited output. Example structure:",
      "<spans>",
      exampleOutput,
      "</spans>",
      "<keywords>example keyword, another keyword</keywords>",
    ].join("\n");
  }

  // Body path repair
  const cleanedJD = ctx.jobDescription
    ? cleanJobDescription(ctx.jobDescription)
    : "";

  return [
    "You are a professional resume writer fixing a LaTeX compile error.",
    "",
    "The previous full-document rewrite caused a LaTeX document to fail compilation.",
    "Your task is to produce a corrected version that avoids the compilation error.",
    "",
    "## CRITICAL RULES (same as before — unchanged)",
    "",
    "### Rule 1: NO FABRICATION (non-negotiable)",
    "You MUST NOT invent, add, or imply any experience, employer, job title, skill,",
    "technology, date, number, GPA, achievement, or metric not already in the original.",
    "",
    "### Rule 2: SENTINEL TOKEN IMMUTABILITY",
    `Each marker is the character "${SENTINEL}" followed by exactly one letter.`,
    `  "${BKSL_TOKEN}"  -- represents a LaTeX backslash, do NOT alter it`,
    `  "${ESC_TOKEN}"   -- represents the marker character itself, do NOT alter it`,
    `Reproduce BOTH characters exactly wherever you see "${SENTINEL}" followed by a letter.`,
    "",
    "### Rule 3: NEVER TYPE A BACKSLASH — WRITE SPECIAL CHARACTERS AS PLAIN TEXT",
    "Every real LaTeX backslash has ALREADY been replaced by the markers in Rule 2.",
    "You must therefore NEVER type a backslash character (\\) yourself, for any reason.",
    "Write special characters as ordinary literal characters — the system escapes them",
    "automatically AFTER you respond. Do NOT add a backslash before any of them:",
    "  & : write a plain & (e.g. R&D, NOT R\\&D)",
    "  % : write a plain % (e.g. 50%, NOT 50\\%)",
    "  # : write a plain # (NOT \\#)",
    "  $ : write a plain $ (NOT \\$)",
    "  _ : write a plain _ (NOT \\_)",
    "Adding your own backslash WILL corrupt the document. Leave ALL escaping to the system.",
    "",
    "### Rule 4: LATEX STRUCTURE IS IMMUTABLE",
    "You may ONLY rewrite natural-language text spans. You MUST NOT add, remove, or",
    "reorder LaTeX commands, environments, or braces.",
    "",
    "### Rule 5: FIX THE COMPILE ERROR",
    "The compile error log is shown below. Read it carefully and adjust your rewrite",
    "to avoid the compilation error. Common fixes:",
    "- Escape special LaTeX characters in rewritten text as described in Rule 3.",
    "- Avoid text that breaks LaTeX command arguments or environments.",
    "",
    "### Rule 6: OUTPUT FORMAT (exact tags required)",
    "Return ONLY:",
    "",
    "<latex>",
    "[the complete corrected document body — all LaTeX structure preserved]",
    "</latex>",
    "<keywords>keyword one, keyword two, keyword three, keyword four, keyword five</keywords>",
    "",
    "---",
    "",
    "## COMPILE ERROR LOG",
    "",
    cappedLog,
    "",
    "---",
    ...(cleanedJD ? ["## JOB DESCRIPTION", "", cleanedJD, "", "---", ""] : []),
    "## PREVIOUSLY REWRITTEN DOCUMENT (the version that failed)",
    "",
    ctx.previousLatex,
    "",
    "---",
    "",
    "## YOUR OUTPUT",
  ].join("\n");
}

// ---------------------------------------------------------------------------
// Overfull shortening prompt (Layer 2 — post-compile overfull re-pass)
// ---------------------------------------------------------------------------

/**
 * OverfullContext — information about the detected Overfull \hbox lines.
 *
 * This is passed to `buildShorteningPrompt` so the model receives a concrete
 * description of the overflow severity without ever receiving the raw compile
 * log (the route extracts only the magnitude counts from the log before calling
 * this function, ensuring no privacy-sensitive paths).
 *
 * - `overfullCount`  — number of lines that exceeded the overfull threshold.
 * - `overfullMaxPt`  — worst-case overfull magnitude in pt. Used to frame the
 *                       instruction concretely: a 20 pt overfull needs tighter
 *                       trimming than a 6 pt one.
 * - `path`           — which pipeline path produced the over-wide LaTeX.
 *                       Drives which output schema (spans or latex) to request.
 * - `encodedSpans`   — span path only: the original encoded spans.
 * - `spanIds`        — span path only: the expected span ids in output order.
 * - `jobDescription` — body path only: cleaned JD for context.
 */
export interface OverfullContext {
  overfullCount: number;
  overfullMaxPt: number;
  path: "span" | "body";
  /** Span path only — the original encoded spans (same as the initial prompt). */
  encodedSpans?: EncodedSpan[];
  /** Span path only — the expected span ids. */
  spanIds?: string[];
  /** Body path only — the job description (cleaned for context). */
  jobDescription?: string;
}

/**
 * buildShorteningPrompt — build the prompt for the one-shot overfull shortening
 * re-pass. Called when the compile log contains material Overfull \hbox warnings
 * (lines running past the right margin) after an otherwise successful compile.
 *
 * The model is instructed to tighten its longest rewrites so that those lines
 * fit within the column width. This is NOT a compile-error repair — the PDF
 * compiled successfully, but some lines overflow the right margin.
 *
 * Output schema is identical to the original path so the provider can parse and
 * reassemble identically (same as the repair prompt approach).
 *
 * INVARIANT: the raw compile log is NEVER embedded in this prompt. Only the
 * parsed summary (count + max_pt) is included — these are numeric values from
 * Tectonic diagnostic output and contain no resume prose content.
 *
 * @param ctx  OverfullContext describing the detected overflow and the path.
 * @returns    The complete shortening prompt string.
 */
export function buildShorteningPrompt(ctx: OverfullContext): string {
  // Describe the overflow severity in pt without logging the log.
  // Framing: "N lines of text run X.XX pt past the right margin."
  const severityLine = `${ctx.overfullCount} line${ctx.overfullCount === 1 ? "" : "s"} of text in your output run${ctx.overfullCount === 1 ? "s" : ""} past the right margin of the page (worst case: ${ctx.overfullMaxPt.toFixed(2)} pt too wide).`;

  if (ctx.path === "span") {
    const spans = ctx.encodedSpans ?? [];
    const ids = ctx.spanIds ?? spans.map((s) => s.id);
    const spanMap = spans
      .map(({ id, encodedText }) => `${id}: ${encodedText}`)
      .join("\n");
    const exampleIds = ids.slice(0, 2);
    const exampleOutput =
      exampleIds.length > 0
        ? exampleIds
            .map((id) => `<span id="${id}">shortened text for ${id}</span>`)
            .join("\n")
        : '<span id="S1">shortened text for S1</span>';

    return [
      "You are a professional resume writer. Your previous text rewrites were good,",
      "but some lines are too long and run off the right side of the page in the",
      "compiled PDF. Your task is to shorten your longest rewrites so all text fits",
      "within the page width.",
      "",
      `${severityLine}`,
      "",
      "## CRITICAL RULES",
      "",
      "### Rule 1: SHORTEN YOUR LONGEST REWRITES",
      "Your primary task is to tighten the prose in the rewritten spans so that",
      "lines no longer overflow the right margin. Focus on:",
      "- Cutting unnecessary words, qualifiers, and filler phrases.",
      "- Replacing wordy constructions with concise equivalents.",
      "- Removing parenthetical additions that were not in the original.",
      "- Each rewrite MUST be no longer than the original span — shorter is better.",
      "If a span is not contributing to the overflow, you may leave it unchanged.",
      "",
      "### Rule 2: NO FABRICATION (non-negotiable)",
      "You MUST NOT invent, add, or imply any experience, employer, job title, skill,",
      "technology, date, number, GPA, achievement, or metric not already in the original.",
      "",
      "### Rule 3: SENTINEL TOKEN IMMUTABILITY",
      `Each marker is the character "${SENTINEL}" followed by exactly one letter.`,
      `  "${BKSL_TOKEN}"  -- represents a LaTeX backslash, do NOT alter it`,
      `  "${ESC_TOKEN}"   -- represents the marker character itself, do NOT alter it`,
      `Reproduce BOTH characters exactly wherever you see "${SENTINEL}" followed by a letter.`,
      "",
      "### Rule 4: NEVER TYPE A BACKSLASH — WRITE SPECIAL CHARACTERS AS PLAIN TEXT",
      "Every real LaTeX backslash has ALREADY been replaced by the markers in Rule 3.",
      "You must therefore NEVER type a backslash character (\\) yourself, for any reason.",
      "Write special characters as ordinary literal characters — the system escapes them",
      "automatically AFTER you respond. Do NOT add a backslash before any of them:",
      "  & : write a plain & (e.g. R&D, NOT R\\&D)",
      "  % : write a plain % (e.g. 50%, NOT 50\\%)",
      "  # : write a plain # (NOT \\#)",
      "  $ : write a plain $ (NOT \\$)",
      "  _ : write a plain _ (NOT \\_)",
      "Adding your own backslash WILL corrupt the document. Leave ALL escaping to the system.",
      "",
      "You MUST NOT introduce any new LaTeX commands (e.g. \\textbf{}, \\emph{}) that",
      "are NOT already present in the original span text. Rewrite prose only.",
      "",
      "### Rule 5: OUTPUT FORMAT (exact tags required)",
      "Return ONLY:",
      "",
      "<spans>",
      '<span id="ID">shortened text</span>',
      "[one <span>...</span> entry for EVERY id you received, in any order]",
      "</spans>",
      "<keywords>keyword one, keyword two, keyword three, keyword four, keyword five</keywords>",
      "",
      "- Every id you received MUST appear exactly once in the output.",
      "- The <span> closing tag is </span> -- do NOT omit it or truncate it.",
      "- The </spans> closing tag MUST appear after all span entries.",
      "- The <keywords> block MUST appear after </spans> and MUST have a </keywords> closing tag.",
      "",
      "---",
      "",
      "## ORIGINAL SPAN TEXTS (for reference — your rewrites must be no longer than these)",
      "",
      spanMap,
      "",
      "---",
      "",
      "## YOUR OUTPUT",
      "",
      "Return ONLY the tag-delimited output. Example structure:",
      "<spans>",
      exampleOutput,
      "</spans>",
      "<keywords>example keyword, another keyword</keywords>",
    ].join("\n");
  }

  // Body path.
  const cleanedJD = ctx.jobDescription
    ? cleanJobDescription(ctx.jobDescription)
    : "";

  return [
    "You are a professional resume writer. Your previous document rewrite was good,",
    "but some lines are too long and run off the right side of the page in the",
    "compiled PDF. Your task is to shorten the over-long prose so all text fits",
    "within the page width.",
    "",
    `${severityLine}`,
    "",
    "## CRITICAL RULES",
    "",
    "### Rule 1: SHORTEN YOUR LONGEST REWRITES",
    "Your primary task is to tighten the prose in the rewritten text so that",
    "lines no longer overflow the right margin. Focus on:",
    "- Cutting unnecessary words, qualifiers, and filler phrases.",
    "- Replacing wordy constructions with concise equivalents.",
    "- Removing parenthetical additions that were not in the original.",
    "- Each rewritten passage MUST be no longer than the original — shorter is better.",
    "If a passage is not contributing to the overflow, you may leave it unchanged.",
    "",
    "### Rule 2: NO FABRICATION (non-negotiable)",
    "You MUST NOT invent, add, or imply any experience, employer, job title, skill,",
    "technology, date, number, GPA, achievement, or metric not already in the original.",
    "",
    "### Rule 3: SENTINEL TOKEN IMMUTABILITY",
    `Each marker is the character "${SENTINEL}" followed by exactly one letter.`,
    `  "${BKSL_TOKEN}"  -- represents a LaTeX backslash, do NOT alter it`,
    `  "${ESC_TOKEN}"   -- represents the marker character itself, do NOT alter it`,
    `Reproduce BOTH characters exactly wherever you see "${SENTINEL}" followed by a letter.`,
    "",
    "### Rule 4: NEVER TYPE A BACKSLASH — WRITE SPECIAL CHARACTERS AS PLAIN TEXT",
    "Every real LaTeX backslash has ALREADY been replaced by the markers in Rule 3.",
    "You must therefore NEVER type a backslash character (\\) yourself, for any reason.",
    "Write special characters as ordinary literal characters — the system escapes them",
    "automatically AFTER you respond. Do NOT add a backslash before any of them:",
    "  & : write a plain & (e.g. R&D, NOT R\\&D)",
    "  % : write a plain % (e.g. 50%, NOT 50\\%)",
    "  # : write a plain # (NOT \\#)",
    "  $ : write a plain $ (NOT \\$)",
    "  _ : write a plain _ (NOT \\_)",
    "Adding your own backslash WILL corrupt the document. Leave ALL escaping to the system.",
    "",
    "### Rule 5: LATEX STRUCTURE IS IMMUTABLE",
    "You may ONLY rewrite natural-language text spans. You MUST NOT add, remove, or",
    "reorder LaTeX commands, environments, or braces.",
    "",
    "### Rule 6: OUTPUT FORMAT (exact tags required)",
    "Return ONLY:",
    "",
    "<latex>",
    "[the complete rewritten document body — all LaTeX structure preserved, prose shortened]",
    "</latex>",
    "<keywords>keyword one, keyword two, keyword three, keyword four, keyword five</keywords>",
    "",
    "- Do NOT add prose before <latex> or after </keywords>.",
    "- The </latex> closing tag MUST appear. The </keywords> closing tag MUST appear.",
    "",
    "---",
    "",
    ...(cleanedJD ? ["## JOB DESCRIPTION", "", cleanedJD, "", "---", ""] : []),
    "## YOUR OUTPUT",
  ].join("\n");
}
