/**
 * lib/latex/split.ts — M3: Extract natural-language text spans from a LaTeX resume.
 *
 * ## Span model (Design decision: Option A — whole-span extraction)
 *
 * Each extracted span covers the FULL text content of a prose-bearing command
 * argument, including any inline markup such as \textbf{...} or \textit{...}.
 * The span text is exactly source.slice(span.start, span.end).
 *
 * Rationale for Option A over Option B (splitting around inline commands):
 *  - Round-trip identity is trivially exact: we record character offsets and
 *    splice verbatim, so structure is never touched.
 *  - Inline commands (\textbf, \textit, \textless{}, \textbar{}, \%) are opaque
 *    to the splitter — they survive in the span text and are handled in M4 via
 *    backslash encoding + immutability instructions to the model.
 *  - One span per bullet/heading argument is also simpler for the model: it sees
 *    one coherent sentence and rewrites it as one unit.
 *
 * ## What IS extracted (prose spans)
 *
 * Commands targeted (these carry natural-language text a human would reword).
 * All extraction is restricted to the document body (\begin{document}…\end{document})
 * to avoid false positives from preamble macro definitions.
 *
 *   \resumeSubItem{<prose>}
 *     — Full bullet content. May contain inline markup. Entire argument = 1 span.
 *
 *   \resumeSubheading{arg1}{arg2}{arg3}{arg4}
 *     — arg1: organisation/project name  → span (prose)
 *     — arg2: location                   → NOT a span (city/state, non-rewordable)
 *     — arg3: role/degree title          → span (prose)
 *     — arg4: date range                 → NOT a span (dates are immutable)
 *
 *   \item{\small <content>}  (skills-section pattern, e.g. Jake's-style template)
 *     — The content of \item{...} is extracted as one span. Leading \small token
 *       is stripped from the span boundary (it's a font-size command, not prose).
 *       Span starts AFTER \small\s* and ends before the closing brace.
 *
 *   Plain \item <prose> (itemize-based resumes, moderncv cventry bodies)
 *     — The prose text following \item up to the next \item, \end{environment},
 *       or end-of-environment-body is extracted as a span.
 *
 *   \cvitem{label}{<prose>}  (moderncv pattern)
 *     — The second argument (prose content) is a span. First arg (label) is not.
 *
 * ## What is NOT extracted (immutable structure)
 *
 *   - The entire preamble (\documentclass … \begin{document})
 *   - \section{} and \section*{} headings (structural labels)
 *   - \href{URL}{display-text} — the display text is often a bare URL mirror;
 *     left immutable. Tier-2 fallback handles resumes with prose in \href.
 *   - Location arguments of \resumeSubheading (arg2)
 *   - Date arguments of \resumeSubheading (arg4)
 *   - The heading block (\begin{center}…\end{center} at the top of the doc)
 *   - Numbers, percentages (\%), GPA values, measure quantities
 *   - LaTeX commands, environments, and delimiters themselves
 *
 * ## Tier-2 fallback seam
 *
 * If `extractSpans` cannot identify ANY spans (e.g. an unknown class with no
 * recognised commands), it returns `{ spans: [], usedFallback: true }`. The
 * caller (M4 orchestration) is responsible for routing to the full-document
 * fallback path in that case. The seam is intentionally minimal in M3.
 *
 * ## Offset contract
 *
 * `start` and `end` are character-index offsets into the original JS string
 * (UTF-16 code units). For all-ASCII or BMP-only sources (all expected resume
 * LaTeX), this equals a byte offset. `source.slice(span.start, span.end)`
 * always equals `span.text`, unconditionally.
 */

import type { ExtractedSpan, SplitResult } from "@/lib/types";

// ---------------------------------------------------------------------------
// Document body extraction
// ---------------------------------------------------------------------------

/**
 * findDocumentBody — returns the start and end character offsets of the content
 * inside \begin{document}…\end{document}.
 *
 * All span extraction is restricted to this region to avoid false positives
 * from preamble macro definitions (e.g. \newcommand bodies that contain
 * \begin{itemize}, \item, or even \resumeSubItem tokens).
 *
 * Returns null if the markers are not found (allows callers to fall back).
 */
function findDocumentBody(
  source: string
): { bodyStart: number; bodyEnd: number } | null {
  const beginDoc = "\\begin{document}";
  const endDoc = "\\end{document}";

  const beginIdx = source.indexOf(beginDoc);
  if (beginIdx === -1) return null;
  const bodyStart = beginIdx + beginDoc.length;

  const endIdx = source.indexOf(endDoc, bodyStart);
  if (endIdx === -1) return null;

  return { bodyStart, bodyEnd: endIdx };
}

// ---------------------------------------------------------------------------
// Internal scanner helpers
// ---------------------------------------------------------------------------

/**
 * findMatchingBrace — given `source` and an `openPos` pointing at a `{`,
 * returns the index of the matching `}`, respecting nesting depth.
 *
 * Backslash-prefixed characters are skipped so that `\{` and `\}` do not
 * affect the depth count. A LaTeX `%` comment is NOT skipped here; that
 * would complicate the scanner significantly and comments in argument text
 * are unusual in resumes.
 *
 * Returns -1 if no matching brace is found (malformed source).
 */
function findMatchingBrace(source: string, openPos: number): number {
  if (source[openPos] !== "{") return -1;
  let depth = 0;
  for (let i = openPos; i < source.length; i++) {
    const ch = source[i];
    if (ch === "\\") {
      // Skip the next character — it's escaped (handles \{ and \}).
      i++;
      continue;
    }
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/**
 * extractBracedArg — finds the opening `{` at or after `searchFrom`, then
 * returns the index of that `{`, the matching `}`, and the content between them.
 *
 * The opening `{` must appear within `maxSkip` characters (default 200) of
 * `searchFrom`. This prevents accidentally grabbing a wrong brace group when
 * there is a lot of whitespace/newlines between the command name and its
 * argument, and ensures we don't scan past unrelated tokens.
 *
 * Skips `[optional]` bracket groups before the opening `{` (common in LaTeX).
 *
 * Returns null if no `{` is found within the window or no matching `}` exists.
 */
function extractBracedArg(
  source: string,
  searchFrom: number,
  maxSkip = 200
): { openPos: number; closePos: number; content: string } | null {
  const limit = Math.min(searchFrom + maxSkip, source.length);
  let openPos = -1;
  for (let i = searchFrom; i < limit; i++) {
    const ch = source[i];
    if (ch === "\\") { i++; continue; } // skip escaped char
    if (ch === "[") {
      // Skip optional argument [...]
      let j = i + 1;
      while (j < limit && source[j] !== "]") j++;
      i = j; // i will be incremented by the for-loop
      continue;
    }
    if (ch === "{") { openPos = i; break; }
  }
  if (openPos === -1) return null;
  const closePos = findMatchingBrace(source, openPos);
  if (closePos === -1) return null;
  return { openPos, closePos, content: source.slice(openPos + 1, closePos) };
}

// ---------------------------------------------------------------------------
// Pattern matchers (all restricted to bodyStart..bodyEnd)
// ---------------------------------------------------------------------------

/**
 * extractResumeSubItemSpans — finds all \resumeSubItem{...} occurrences and
 * records the content of each brace group as a span.
 */
function extractResumeSubItemSpans(
  source: string,
  bodyStart: number,
  bodyEnd: number,
  spans: ExtractedSpan[],
  counter: { n: number }
): void {
  const cmd = "\\resumeSubItem";
  let pos = bodyStart;
  while (pos < bodyEnd) {
    const idx = source.indexOf(cmd, pos);
    if (idx === -1 || idx >= bodyEnd) break;
    const searchFrom = idx + cmd.length;
    const arg = extractBracedArg(source, searchFrom);
    if (arg !== null && arg.closePos <= bodyEnd) {
      const text = arg.content;
      if (text.trim().length > 0) {
        counter.n++;
        spans.push({
          id: `S${counter.n}`,
          text,
          start: arg.openPos + 1,
          end: arg.closePos,
        });
      }
    }
    pos = (arg !== null ? arg.closePos : searchFrom) + 1;
  }
}

/**
 * extractResumeSubheadingSpans — finds all \resumeSubheading{A}{B}{C}{D}
 * occurrences within the body and extracts:
 *   - arg1 (A): organisation / project name → span
 *   - arg3 (C): role / degree title         → span
 * arg2 (location) and arg4 (date) are intentionally skipped.
 */
function extractResumeSubheadingSpans(
  source: string,
  bodyStart: number,
  bodyEnd: number,
  spans: ExtractedSpan[],
  counter: { n: number }
): void {
  const cmd = "\\resumeSubheading";
  let pos = bodyStart;
  while (pos < bodyEnd) {
    const idx = source.indexOf(cmd, pos);
    if (idx === -1 || idx >= bodyEnd) break;
    let searchFrom = idx + cmd.length;

    // arg1 — organisation name → SPAN
    const arg1 = extractBracedArg(source, searchFrom);
    if (arg1 === null || arg1.closePos > bodyEnd) { pos = idx + 1; continue; }
    const text1 = arg1.content.trim();
    if (text1.length > 0) {
      counter.n++;
      spans.push({
        id: `S${counter.n}`,
        text: arg1.content,
        start: arg1.openPos + 1,
        end: arg1.closePos,
      });
    }
    searchFrom = arg1.closePos + 1;

    // arg2 — location → skip (not prose)
    const arg2 = extractBracedArg(source, searchFrom);
    if (arg2 === null || arg2.closePos > bodyEnd) { pos = arg1.closePos + 1; continue; }
    searchFrom = arg2.closePos + 1;

    // arg3 — role/degree → SPAN
    const arg3 = extractBracedArg(source, searchFrom);
    if (arg3 === null || arg3.closePos > bodyEnd) { pos = arg2.closePos + 1; continue; }
    const text3 = arg3.content.trim();
    if (text3.length > 0) {
      counter.n++;
      spans.push({
        id: `S${counter.n}`,
        text: arg3.content,
        start: arg3.openPos + 1,
        end: arg3.closePos,
      });
    }

    // arg4 — date range → skip (not prose). Advance past it.
    const arg4 = extractBracedArg(source, arg3.closePos + 1);
    pos = (arg4 !== null ? arg4.closePos : arg3.closePos) + 1;
  }
}

/**
 * extractItemSmallSpans — handles the skills-section pattern used in Jake's-style
 * templates:
 *   \item{\small
 *     \textbf{Category:} list, of, items
 *   }
 *
 * The content of \item{...} is extracted as one span. The leading `\small\s*`
 * token is stripped from the span boundaries (it's a font-size command, not prose),
 * so the span starts immediately after it.
 *
 * Only `\item{...}` (with the `{` directly following `\item`) is matched here.
 * Plain `\item text` patterns are handled by extractPlainItemSpans.
 */
function extractItemSmallSpans(
  source: string,
  bodyStart: number,
  bodyEnd: number,
  spans: ExtractedSpan[],
  counter: { n: number }
): void {
  const cmd = "\\item";
  let pos = bodyStart;
  while (pos < bodyEnd) {
    const idx = source.indexOf(cmd, pos);
    if (idx === -1 || idx >= bodyEnd) break;

    const afterCmd = idx + cmd.length;

    // Only horizontal whitespace (spaces/tabs) is allowed between \item and {.
    // A newline means it's a plain \item — handled by extractPlainItemSpans.
    let k = afterCmd;
    while (k < source.length && (source[k] === " " || source[k] === "\t")) k++;

    if (source[k] !== "{") {
      pos = idx + 1;
      continue;
    }

    const arg = extractBracedArg(source, k);
    if (arg === null || arg.closePos > bodyEnd) { pos = idx + 1; continue; }

    const rawContent = arg.content;
    // Strip leading \small token if present.
    const smallMatch = rawContent.match(/^\\small\s*/);
    let spanStart = arg.openPos + 1;
    const spanEnd = arg.closePos;
    let spanText = rawContent;

    if (smallMatch) {
      spanStart = arg.openPos + 1 + smallMatch[0].length;
      spanText = rawContent.slice(smallMatch[0].length);
    }

    if (spanText.trim().length > 0) {
      counter.n++;
      spans.push({
        id: `S${counter.n}`,
        text: spanText,
        start: spanStart,
        end: spanEnd,
      });
    }

    pos = arg.closePos + 1;
  }
}

/**
 * extractPlainItemSpans — handles plain `\item <prose>` patterns (no braces)
 * inside \begin{itemize} … \end{itemize} and \begin{enumerate} … \end{enumerate}
 * environments within the document body.
 *
 * Each span runs from immediately after `\item` (past optional `[label]` and
 * whitespace) to just before the next `\item` keyword or `\end{...}` marker,
 * with trailing whitespace trimmed.
 */
function extractPlainItemSpans(
  source: string,
  bodyStart: number,
  bodyEnd: number,
  spans: ExtractedSpan[],
  counter: { n: number }
): void {
  const body = source.slice(bodyStart, bodyEnd);
  const bodyOffset = bodyStart;

  const envPattern = /\\begin\{(itemize|enumerate)\}/g;
  let envMatch: RegExpExecArray | null;

  while ((envMatch = envPattern.exec(body)) !== null) {
    const envName = envMatch[1];
    const envBodyStart = envMatch.index + envMatch[0].length;
    const endTag = `\\end{${envName}}`;
    const envEnd = body.indexOf(endTag, envBodyStart);
    if (envEnd === -1) continue;

    const envBody = body.slice(envBodyStart, envEnd);
    const envOffset = bodyOffset + envBodyStart;

    // Find all \item tokens inside this environment body.
    // The regex matches \item with optional [label] and following whitespace.
    const itemPattern = /\\item(?:\[([^\]]*)\])?\s*/g;
    let itemMatch: RegExpExecArray | null;
    const items: Array<{ textStart: number; matchEnd: number }> = [];

    while ((itemMatch = itemPattern.exec(envBody)) !== null) {
      const matchEnd = itemMatch.index + itemMatch[0].length;
      // Skip braced \item{...} — those are handled by extractItemSmallSpans.
      if (envBody[matchEnd] === "{") continue;
      items.push({ textStart: matchEnd, matchEnd });
    }

    for (let i = 0; i < items.length; i++) {
      const textStart = items[i].textStart;
      // Text runs until the start of the next \item keyword, or end of envBody.
      const textEnd =
        i + 1 < items.length
          ? findItemKeywordStart(envBody, textStart, items[i + 1].textStart)
          : envBody.length;

      const rawText = envBody.slice(textStart, textEnd).trimEnd();
      if (rawText.trim().length === 0) continue;

      counter.n++;
      spans.push({
        id: `S${counter.n}`,
        text: rawText,
        start: envOffset + textStart,
        end: envOffset + textStart + rawText.length,
      });
    }
  }
}

/**
 * findItemKeywordStart — find the position of the `\item` keyword immediately
 * preceding `nextTextStart` in `text`.
 *
 * `nextTextStart` is the start of the prose of the NEXT item (after `\item\s*`).
 * We walk backwards to find where the `\item` keyword itself begins, so we can
 * correctly terminate the CURRENT item's text.
 */
function findItemKeywordStart(
  text: string,
  currentTextStart: number,
  nextTextStart: number
): number {
  // The region between currentTextStart and nextTextStart contains the current
  // item's prose PLUS the `\item[optional]\s*` prefix of the next item.
  // We want to cut at the start of `\item`.
  const region = text.slice(currentTextStart, nextTextStart);
  // Find the last \item in this region.
  const re = /\\item(?:\[[^\]]*\])?\s*$/;
  const m = re.exec(region);
  return m ? currentTextStart + m.index : nextTextStart;
}

/**
 * extractCvItemSpans — handles the moderncv \cvitem{label}{prose} pattern.
 * The first argument (label/category) is skipped; the second (prose) is a span.
 */
function extractCvItemSpans(
  source: string,
  bodyStart: number,
  bodyEnd: number,
  spans: ExtractedSpan[],
  counter: { n: number }
): void {
  const cmd = "\\cvitem";
  let pos = bodyStart;
  while (pos < bodyEnd) {
    const idx = source.indexOf(cmd, pos);
    if (idx === -1 || idx >= bodyEnd) break;
    let searchFrom = idx + cmd.length;

    // arg1 — label → skip
    const arg1 = extractBracedArg(source, searchFrom);
    if (arg1 === null || arg1.closePos > bodyEnd) { pos = idx + 1; continue; }
    searchFrom = arg1.closePos + 1;

    // arg2 — prose → SPAN
    const arg2 = extractBracedArg(source, searchFrom);
    if (arg2 === null || arg2.closePos > bodyEnd) { pos = arg1.closePos + 1; continue; }
    const text = arg2.content.trim();
    if (text.length > 0) {
      counter.n++;
      // For round-trip identity we use the untrimmed content and untrimmed positions.
      spans.push({
        id: `S${counter.n}`,
        text: arg2.content,
        start: arg2.openPos + 1,
        end: arg2.closePos,
      });
    }

    pos = arg2.closePos + 1;
  }
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * extractSpans — parse a LaTeX resume source string and return all
 * natural-language text spans with their character-offset positions.
 *
 * The returned spans are sorted by `start` offset (ascending).
 * `source.slice(span.start, span.end) === span.text` for every span.
 *
 * Pure function — no I/O, no side effects, no logging of resume content.
 *
 * @param source  The raw LaTeX source string.
 * @returns       SplitResult with the ordered span array and fallback flag.
 */
export function extractSpans(source: string): SplitResult {
  // Restrict all extraction to the document body to avoid preamble false-positives.
  const bodyBounds = findDocumentBody(source);
  if (bodyBounds === null) {
    // No \begin{document} found — might be a fragment or non-standard doc.
    // Treat the entire string as the body (best-effort for edge cases).
    return extractFromRegion(source, 0, source.length);
  }

  const { bodyStart, bodyEnd } = bodyBounds;
  return extractFromRegion(source, bodyStart, bodyEnd);
}

/**
 * extractFromRegion — run all matchers within [regionStart, regionEnd).
 */
function extractFromRegion(
  source: string,
  regionStart: number,
  regionEnd: number
): SplitResult {
  const spans: ExtractedSpan[] = [];
  const counter = { n: 0 };

  // Run all pattern matchers. Order here determines priority in case of
  // accidental overlap (which deduplication will resolve afterward).
  extractResumeSubheadingSpans(source, regionStart, regionEnd, spans, counter);
  extractResumeSubItemSpans(source, regionStart, regionEnd, spans, counter);
  extractItemSmallSpans(source, regionStart, regionEnd, spans, counter);
  extractPlainItemSpans(source, regionStart, regionEnd, spans, counter);
  extractCvItemSpans(source, regionStart, regionEnd, spans, counter);

  // Sort by start offset so spans are in document order.
  spans.sort((a, b) => a.start - b.start);

  // Deduplicate: remove any span entirely contained within or overlapping another.
  const deduped = deduplicateSpans(spans);

  // Re-number in reading order (S1, S2, …).
  deduped.forEach((span, i) => {
    span.id = `S${i + 1}`;
  });

  // Tier-2 fallback seam: no spans found → signal caller to use full-doc path.
  if (deduped.length === 0) {
    return { spans: [], usedFallback: true };
  }

  return { spans: deduped, usedFallback: false };
}

/**
 * deduplicateSpans — remove spans that are entirely contained within a prior
 * span, or that partially overlap with a prior span (keeps the earlier one).
 *
 * Input MUST be sorted by `start` ascending (guaranteed by the sort above).
 * Does NOT re-number ids (caller does that).
 *
 * M4 NOTE (partial-overlap behaviour): when a later span partially overlaps a
 * prior span, we currently drop the later span silently. For the M3 identity
 * gate this is harmless — the original text is preserved verbatim at the kept
 * span's position. In M4, however, a dropped span means content goes
 * un-tailored without any signal to the caller. M4 should either:
 *   (a) surface a warning / metric so the overlap is observable, or
 *   (b) treat unexpected partial overlap as a tier-2 fallback trigger, since
 *       it indicates a resume whose structure the splitter didn't fully model.
 * Do NOT remove this silent-drop behaviour without addressing (a) or (b) first.
 */
function deduplicateSpans(spans: ExtractedSpan[]): ExtractedSpan[] {
  const result: ExtractedSpan[] = [];
  for (const span of spans) {
    if (result.length > 0) {
      const prev = result[result.length - 1];
      // Contained within prev: skip.
      if (span.start >= prev.start && span.end <= prev.end) continue;
      // Partial overlap with prev: skip (keep prev, the earlier one).
      // See M4 NOTE above — this drop is currently silent.
      if (span.start < prev.end) continue;
    }
    result.push(span);
  }
  return result;
}
