/**
 * lib/latex/parse.ts — Model-output extraction (M4, Invariants §5.2 / §5.3).
 *
 * ## Tag schema
 *
 * The model returns one of two formats depending on the path taken:
 *
 * ### Primary path (span substitution, D1):
 *
 * ```
 * <spans>
 * <span id="S1">rewritten text for span S1</span>
 * <span id="S2">rewritten text for span S2</span>
 * ...
 * </spans>
 * <keywords>keyword one, keyword two, keyword three</keywords>
 * ```
 *
 * ### Tier-2 fallback path (full-body rewrite):
 *
 * ```
 * <latex>
 * ...full rewritten LaTeX body...
 * </latex>
 * <keywords>keyword one, keyword two, keyword three</keywords>
 * ```
 *
 * ## Extraction rules (enforced)
 *
 * All extraction is done by regex — NEVER JSON.parse() on model output.
 *
 * A missing or truncated closing tag (e.g. the model stopped generating before
 * `</spans>` or `</keywords>`) is a hard failure — the parser throws a typed
 * ParseError. The caller is responsible for deciding whether to retry.
 *
 * A missing span id (a span that was sent but not returned by the model) is a
 * hard failure — the caller decides whether to retry or fall back.
 *
 * Span text between `<span id="Sx">` and `</span>` is returned verbatim
 * (no trimming, no post-processing). The decode() call lives in the caller
 * (lib/tailor/provider.ts) so tests can verify parse alone.
 *
 * ## What this is NOT
 *
 * This module does not call decode() — that is the caller's responsibility so
 * the encode/decode cycle is explicit and auditable in one place (provider.ts).
 * This module only extracts and validates structure.
 */

// ---------------------------------------------------------------------------
// Typed error
// ---------------------------------------------------------------------------

/**
 * ParseErrorKind — the category of parse failure.
 *
 * - "MISSING_SPANS_CLOSE"   — `</spans>` tag not found (truncated output, span path).
 * - "MISSING_SPAN_BLOCK"    — `<spans>` opening tag not found (span path).
 * - "MISSING_LATEX_CLOSE"   — `</latex>` tag not found (tier-2 path).
 * - "MISSING_LATEX_BLOCK"   — `<latex>` opening tag not found (tier-2 path).
 * - "MISSING_KEYWORDS_CLOSE"— `</keywords>` tag not found.
 * - "MISSING_KEYWORDS_BLOCK"— `<keywords>` opening tag not found.
 * - "MISSING_SPAN_IDS"      — one or more expected span ids absent from output.
 */
export type ParseErrorKind =
  | "MISSING_SPANS_CLOSE"
  | "MISSING_SPAN_BLOCK"
  | "MISSING_LATEX_CLOSE"
  | "MISSING_LATEX_BLOCK"
  | "MISSING_KEYWORDS_CLOSE"
  | "MISSING_KEYWORDS_BLOCK"
  | "MISSING_SPAN_IDS";

/** Typed error thrown by all parse functions on any structural failure. */
export class ParseError extends Error {
  constructor(
    public readonly kind: ParseErrorKind,
    message: string,
    public readonly missingIds?: string[],
  ) {
    super(message);
    this.name = "ParseError";
  }
}

// ---------------------------------------------------------------------------
// Span-path parsing
// ---------------------------------------------------------------------------

/**
 * ParsedSpans — result of parseSpans().
 * `rewritten` maps each span id to its rewritten text (still encoded — caller
 * must call decode() on each value).
 * `keywords` is the array of extracted keywords.
 */
export interface ParsedSpans {
  rewritten: Record<string, string>;
  keywords: string[];
}

/**
 * parseSpans — extract span rewrites and keywords from the model's span-path output.
 *
 * Throws ParseError on any structural problem:
 *   - Missing <spans> or </spans>
 *   - Missing <keywords> or </keywords>
 *   - Any of the `expectedIds` not present in the output
 *
 * @param output      Raw model output string.
 * @param expectedIds Array of span ids that were sent to the model (e.g. ["S1","S2"]).
 *                    A missing id in the output causes a MISSING_SPAN_IDS failure.
 * @returns           ParsedSpans with rewritten map and keywords array.
 * @throws            ParseError on any structural failure.
 */
export function parseSpans(
  output: string,
  expectedIds: string[],
): ParsedSpans {
  // --- Locate <spans>...</spans> block ---
  const spansOpenTag = "<spans>";
  const spansCloseTag = "</spans>";

  const spansOpenIdx = output.indexOf(spansOpenTag);
  if (spansOpenIdx === -1) {
    throw new ParseError(
      "MISSING_SPAN_BLOCK",
      `Model output missing <spans> opening tag. Output head: ${output.slice(0, 200)}`,
    );
  }

  const spansCloseIdx = output.indexOf(spansCloseTag, spansOpenIdx + spansOpenTag.length);
  if (spansCloseIdx === -1) {
    throw new ParseError(
      "MISSING_SPANS_CLOSE",
      `Model output has <spans> but no </spans> — output appears truncated. Output tail: ${output.slice(-200)}`,
    );
  }

  const spansBlock = output.slice(
    spansOpenIdx + spansOpenTag.length,
    spansCloseIdx,
  );

  // --- Extract individual <span id="Sx">...</span> entries ---
  // The id attribute uses double quotes. Span content may contain newlines,
  // angle brackets (encoded), and anything except the literal string </span>.
  // We use a regex with the 's' (dotAll) flag to handle multiline content.
  const spanTagRe = /<span\s+id="([^"]+)">([\s\S]*?)<\/span>/g;
  const rewritten: Record<string, string> = {};

  let spanMatch: RegExpExecArray | null;
  while ((spanMatch = spanTagRe.exec(spansBlock)) !== null) {
    const spanId = spanMatch[1];
    const spanText = spanMatch[2];
    rewritten[spanId] = spanText;
  }

  // --- Validate: every expected id must be present ---
  const missingIds = expectedIds.filter((id) => !Object.prototype.hasOwnProperty.call(rewritten, id));
  if (missingIds.length > 0) {
    throw new ParseError(
      "MISSING_SPAN_IDS",
      `Model output missing rewritten text for span id(s): ${missingIds.join(", ")}`,
      missingIds,
    );
  }

  // --- Extract <keywords>...</keywords> ---
  const keywords = parseKeywords(output);

  return { rewritten, keywords };
}

// ---------------------------------------------------------------------------
// Tier-2 fallback path parsing
// ---------------------------------------------------------------------------

/**
 * ParsedLatex — result of parseLatex() (tier-2 full-body path).
 * `body` is the full rewritten LaTeX body (encoded — caller must decode).
 * `keywords` is the array of extracted keywords.
 */
export interface ParsedLatex {
  body: string;
  keywords: string[];
}

/**
 * parseLatex — extract the full rewritten body and keywords from the model's
 * tier-2 (full-body) output.
 *
 * Throws ParseError on:
 *   - Missing <latex> or </latex>
 *   - Missing <keywords> or </keywords>
 *
 * @param output  Raw model output string.
 * @returns       ParsedLatex with body and keywords.
 * @throws        ParseError on any structural failure.
 */
export function parseLatex(output: string): ParsedLatex {
  const latexOpenTag = "<latex>";
  const latexCloseTag = "</latex>";

  const latexOpenIdx = output.indexOf(latexOpenTag);
  if (latexOpenIdx === -1) {
    throw new ParseError(
      "MISSING_LATEX_BLOCK",
      `Model output missing <latex> opening tag. Output head: ${output.slice(0, 200)}`,
    );
  }

  const latexCloseIdx = output.indexOf(latexCloseTag, latexOpenIdx + latexOpenTag.length);
  if (latexCloseIdx === -1) {
    throw new ParseError(
      "MISSING_LATEX_CLOSE",
      `Model output has <latex> but no </latex> — output appears truncated. Output tail: ${output.slice(-200)}`,
    );
  }

  const body = output.slice(latexOpenIdx + latexOpenTag.length, latexCloseIdx);

  const keywords = parseKeywords(output);

  return { body, keywords };
}

// ---------------------------------------------------------------------------
// Shared keyword extraction
// ---------------------------------------------------------------------------

/**
 * parseKeywords — extract the comma-separated keyword list from a
 * `<keywords>...</keywords>` block.
 *
 * Throws ParseError if the block is missing or the closing tag is absent.
 * Returns an empty array if the content between the tags is blank.
 *
 * @param output  Raw model output string.
 * @returns       Array of trimmed keyword strings (empty strings filtered out).
 * @throws        ParseError on structural failure.
 */
export function parseKeywords(output: string): string[] {
  const kwOpenTag = "<keywords>";
  const kwCloseTag = "</keywords>";

  const kwOpenIdx = output.indexOf(kwOpenTag);
  if (kwOpenIdx === -1) {
    throw new ParseError(
      "MISSING_KEYWORDS_BLOCK",
      `Model output missing <keywords> opening tag. Output tail: ${output.slice(-200)}`,
    );
  }

  const kwCloseIdx = output.indexOf(kwCloseTag, kwOpenIdx + kwOpenTag.length);
  if (kwCloseIdx === -1) {
    throw new ParseError(
      "MISSING_KEYWORDS_CLOSE",
      `Model output has <keywords> but no </keywords> — output appears truncated. Output tail: ${output.slice(-200)}`,
    );
  }

  const rawKeywords = output.slice(kwOpenIdx + kwOpenTag.length, kwCloseIdx);

  // Split on commas, trim whitespace, filter blanks.
  return rawKeywords
    .split(",")
    .map((kw) => kw.trim())
    .filter((kw) => kw.length > 0);
}
