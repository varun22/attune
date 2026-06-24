/**
 * lib/latex/sanitize.ts — Deterministic safety layer for model-rewritten span text.
 *
 * ## Problem
 *
 * The structural backslash-encoding layer (encode.ts) protects PRE-EXISTING
 * backslashes from model corruption. It does NOT prevent the model from
 * INTRODUCING new unescaped LaTeX special characters that were never in the
 * original text. A job description mentioning "R&D" causes the model to write
 * "R&D Project" with a BARE `&`. When that text is spliced into a `\resumeSubheading`
 * argument that lives inside a `tabular*` environment (`\textbf{#1} & #2 \\`),
 * the extra `&` is interpreted as a column separator — "Misplaced alignment tab
 * character &" → compile failure. The bounded repair loop re-asks the same model,
 * which re-introduces the same `&`, so all repair attempts are exhausted and the
 * user sees a compile error.
 *
 * ## Solution
 *
 * `sanitizeRewrite` is a deterministic pass applied AFTER the model returns a
 * rewritten span and AFTER decode() has restored real backslashes, but BEFORE
 * `reassemble()` splices the text back. It:
 *
 *   1. Escapes bare LaTeX specials the model introduced (`escapeIntroducedSpecials`).
 *   2. Validates that the result introduces no new commands and has balanced braces
 *      (`isRewriteCompileSafe`).
 *   3. If validation passes, returns the sanitized rewrite (model's improved wording
 *      + compile-safe). If validation fails, returns the original span text unchanged
 *      (guaranteed-safe fallback: that span simply isn't tailored, the document still
 *      compiles).
 *
 * This guarantees every span in the output is EITHER a validated-safe rewrite OR
 * the byte-identical original. It does not fix structural LaTeX (that's the compile
 * repair loop's job); it only fixes the one root-cause: bare specials in prose.
 *
 * ## What this is NOT
 *
 * This is NOT `fixSpuriousEscapes()`. It does not repair anything that was in
 * the original. It only escapes characters the model NEWLY INTRODUCED in its
 * rewritten prose. Existing escaped sequences (e.g. `\&`, `\%`) in the original
 * are preserved by the negative lookbehind — they are never double-escaped.
 *
 * ## Stray-backslash guarantee (the `\\&` failure class)
 *
 * Under structural encoding the model is told never to type a backslash, yet it
 * occasionally still does — most damagingly by adding its own `\` in front of an
 * already-encoded backslash token, which decodes to `\\&` (a LaTeX row-break `\\`
 * followed by a bare `&` alignment tab) → "Misplaced alignment tab character &"
 * → compile failure. `escapeIntroducedSpecials` cannot fix this (the `&` is
 * preceded by a `\`, so the lookbehind skips it).
 *
 * `isRewriteCompileSafe` closes this for ALL stray-backslash variants, not just
 * `\\&`: every backslash control sequence in the rewrite must be either a known
 * compile-safe escape (`\&`, `\%`, `\#`, `\$`, `\_`, `\{`, `\}`) or a control
 * sequence that already appears in the ORIGINAL span. A `\\`, `\^`, `\~`, or any
 * invented command the model introduced fails this test, and the span falls back
 * to the byte-identical original — which compiles by definition (it came from a
 * document that compiled). This makes "the document always compiles" a guarantee,
 * not a best effort.
 *
 * @module lib/latex/sanitize
 */

// ---------------------------------------------------------------------------
// escapeIntroducedSpecials
// ---------------------------------------------------------------------------

/**
 * LaTeX special characters that are fatal in tabular/argument contexts when
 * bare (unescaped). We escape these when they are NOT already preceded by a
 * backslash in the decoded rewritten text.
 *
 * Deliberately excluded:
 *   - `~`  : a bare `~` is valid LaTeX (non-breaking space). Not fatal.
 *   - `^`  : only special in math mode; prose rewrites don't enter math mode.
 *   - `{`, `}`: handled by the brace-balance check in isRewriteCompileSafe.
 *             Escaping them here would corrupt command arguments.
 *   - `\`  : already handled structurally by encode/decode. A bare `\` in the
 *             decoded output is a real LaTeX command prefix — not introduced
 *             accidentally.
 */
const BARE_SPECIAL_RE = /(?<!\\)[&%#$_]/g;

/**
 * escapeIntroducedSpecials — escape bare LaTeX special characters in decoded
 * rewritten span text that were NOT already escaped.
 *
 * Operates on DECODED text (real backslashes restored by decode()). Uses a
 * negative lookbehind `(?<!\\)` so already-escaped `\&`, `\%`, `\#`, `\$`,
 * `\_` are left untouched and never double-escaped.
 *
 * Characters escaped: `&` → `\&`, `%` → `\%`, `#` → `\#`, `$` → `\$`,
 * `_` → `\_`.
 *
 * Characters deliberately NOT escaped: `~` (valid bare LaTeX — non-breaking
 * space), `^` (only special in math mode), `{`/`}` (structural — brace
 * balance is checked separately), `\` (structural).
 *
 * `\\&` edge case: the lookbehind sees the immediately preceding character.
 * `\\&` has `\` immediately before `&`, so the lookbehind fires and leaves it
 * alone. In practice this is correct for `\&` (intentionally escaped). For
 * `\\&` (escaped-backslash followed by bare `&`, a vanishingly rare sequence
 * that only arises in unusual table row-ending patterns), the lookbehind
 * would incorrectly leave the `&` bare. Prose rewrites from a language model
 * will never produce `\\&` — the assumption is documented, not papered over.
 *
 * @param text  Decoded rewritten span text from the model.
 * @returns     The same text with bare LaTeX specials escaped.
 */
export function escapeIntroducedSpecials(text: string): string {
  return text.replace(BARE_SPECIAL_RE, (char) => `\\${char}`);
}

// ---------------------------------------------------------------------------
// extractCommandNames
// ---------------------------------------------------------------------------

/**
 * Command-name extraction regex. Matches a backslash followed by one or more
 * ASCII letters. Non-letter command forms (`\\`, `\{`, `\}`, `\&`, etc.) are
 * not LaTeX macro names and are intentionally excluded (they are control
 * sequences but not command names we need to track for the safety check).
 */
const COMMAND_NAME_RE = /\\([a-zA-Z]+)/g;

/**
 * extractCommandNames — return the set of command names appearing in `text`.
 *
 * A command name is a backslash followed by one or more ASCII letters
 * (e.g. `\textbf`, `\resumeSubheading`, `\item`). The leading `\` is included
 * in the set values so callers can compare directly (e.g. `\textbf`).
 *
 * Used by `isRewriteCompileSafe` to detect commands introduced by the model
 * that were not present in the original span text.
 *
 * @param text  Any string (decoded LaTeX or rewritten prose).
 * @returns     Set of command name strings including the leading backslash.
 */
export function extractCommandNames(text: string): Set<string> {
  const names = new Set<string>();
  let match: RegExpExecArray | null;
  // Reset lastIndex because COMMAND_NAME_RE has the 'g' flag (module-level).
  COMMAND_NAME_RE.lastIndex = 0;
  while ((match = COMMAND_NAME_RE.exec(text)) !== null) {
    names.add(`\\${match[1]}`);
  }
  return names;
}

// ---------------------------------------------------------------------------
// extractControlSequences
// ---------------------------------------------------------------------------

/**
 * Control-sequence regex. Matches a backslash followed by EITHER a run of ASCII
 * letters (a command, e.g. `\textbf`) OR exactly one other character (an escape
 * or row-break, e.g. `\&`, `\%`, `\\`, `\^`). The `s` flag lets the single-char
 * branch match a newline after a backslash too. This captures every backslash
 * the model could have emitted, not just named commands.
 */
const CONTROL_SEQ_RE = /\\(?:[a-zA-Z]+|[\s\S])/g;

/**
 * Backslash control sequences that are always compile-safe wherever they appear
 * in prose: the standard LaTeX character escapes. `\\` (row break) is NOT here —
 * it is structural and fatal inside table cells / command arguments, so it is
 * only permitted when it already existed in the original span.
 */
const SAFE_ESCAPES: ReadonlySet<string> = new Set([
  "\\&",
  "\\%",
  "\\#",
  "\\$",
  "\\_",
  "\\{",
  "\\}",
]);

/**
 * extractControlSequences — return the set of backslash control sequences in
 * `text` (commands AND single-char escapes/row-breaks), each including the
 * leading backslash. Used by `isRewriteCompileSafe` to detect ANY backslash the
 * model introduced that is not justified by the original.
 */
export function extractControlSequences(text: string): Set<string> {
  const seqs = new Set<string>();
  let match: RegExpExecArray | null;
  CONTROL_SEQ_RE.lastIndex = 0;
  while ((match = CONTROL_SEQ_RE.exec(text)) !== null) {
    seqs.add(match[0]);
  }
  return seqs;
}

/**
 * Bare circumflex regex — a `^` not preceded by a backslash. Outside math mode
 * this is fatal ("Missing $ inserted"). `escapeIntroducedSpecials` deliberately
 * does not escape it (escaping to `\^` would be an accent command, not a literal
 * `^`), so it is handled as a fall-back trigger in `isRewriteCompileSafe`.
 */
const BARE_CARET_RE = /(?<!\\)\^/;

// ---------------------------------------------------------------------------
// isRewriteCompileSafe
// ---------------------------------------------------------------------------

/**
 * Brace-counting regex. Matches literal `{` or `}` that are NOT preceded by
 * a backslash (i.e. not `\{` or `\}`). Escaped braces are LaTeX literals, not
 * structural; they do not count towards balance.
 */
const BARE_BRACE_RE = /(?<!\\)[{}]/g;

/**
 * isRewriteCompileSafe — validate a rewritten span for compile safety.
 *
 * Returns `true` iff ALL conditions hold:
 *
 *   (a) BRACE BALANCE: unescaped `{` and `}` in `rewritten` are balanced
 *       (equal counts). Escaped `\{` and `\}` are LaTeX literal characters,
 *       not structural braces — they are excluded from the count.
 *
 *   (b) NO UNJUSTIFIED BACKSLASHES: every backslash control sequence in
 *       `rewritten` (commands AND single-char escapes/row-breaks) is either a
 *       known compile-safe escape (`\&`, `\%`, `\#`, `\$`, `\_`, `\{`, `\}`) or
 *       a control sequence that already appears in `original`. This rejects the
 *       `\\&` failure class, invented commands (`\textbf` not in original), and
 *       any other stray backslash the model emitted. (Subsumes the old
 *       command-subset check.)
 *
 *   (c) NO BARE CIRCUMFLEX: a bare `^` (math superscript) outside math mode is
 *       fatal. Allowed only if the original already contained a bare `^`.
 *
 * @param original   The original span text (as extracted from the source).
 * @param rewritten  The sanitized rewrite (after `escapeIntroducedSpecials`).
 * @returns          `true` if the rewrite is safe to splice in, `false` otherwise.
 */
export function isRewriteCompileSafe(original: string, rewritten: string): boolean {
  // --- (a) Brace balance ---
  let openCount = 0;
  BARE_BRACE_RE.lastIndex = 0;
  let braceMatch: RegExpExecArray | null;
  while ((braceMatch = BARE_BRACE_RE.exec(rewritten)) !== null) {
    if (braceMatch[0] === "{") {
      openCount++;
    } else {
      openCount--;
    }
    // Early exit: once unbalanced in the closing direction we can stop.
    if (openCount < 0) return false;
  }
  if (openCount !== 0) return false;

  // --- (b) No unjustified backslashes ---
  // Every control sequence the model emitted must be a known-safe escape OR
  // already present in the original. This is the guarantee that closes `\\&`
  // and every other stray-backslash break: anything else falls back to original.
  const originalSeqs = extractControlSequences(original);
  for (const seq of extractControlSequences(rewritten)) {
    if (SAFE_ESCAPES.has(seq)) continue;
    if (originalSeqs.has(seq)) continue;
    return false;
  }

  // --- (c) No bare circumflex introduced ---
  if (BARE_CARET_RE.test(rewritten) && !BARE_CARET_RE.test(original)) {
    return false;
  }

  return true;
}

// ---------------------------------------------------------------------------
// sanitizeRewrite
// ---------------------------------------------------------------------------

/**
 * sanitizeRewrite — deterministic safety pipeline for a model-rewritten span.
 *
 * Pipeline:
 *   1. `escapeIntroducedSpecials(rewritten)` — fix bare LaTeX specials.
 *   2. `isRewriteCompileSafe(original, escaped)` — validate brace balance and
 *      no new commands.
 *   3a. If safe → return `escaped` (model's improved wording, compile-safe).
 *   3b. If NOT safe → return `original` unchanged (guaranteed-safe fallback;
 *       the span is not tailored but the document compiles).
 *
 * This function operates on DECODED text (after `decode()` has restored real
 * backslashes). It must be called before `reassemble()`.
 *
 * The fallback to `original` is intentionally silent — no error is thrown.
 * A span that cannot be safely rewritten is simply left as-is. The caller
 * (the tailor route) should not log the original or rewritten text (privacy
 * invariant). If it is useful to know how often the fallback fires, an opaque
 * count (no content) can be added as a metric.
 *
 * @param original   The original span text from `ExtractedSpan.text` (decoded).
 * @param rewritten  The model's rewritten span text (after `decode()`).
 * @returns          A compile-safe string: either the sanitized rewrite or the
 *                   original unchanged.
 */
export function sanitizeRewrite(original: string, rewritten: string): string {
  const escaped = escapeIntroducedSpecials(rewritten);
  if (isRewriteCompileSafe(original, escaped)) {
    return escaped;
  }
  // Validation failed — fall back to the original to guarantee compile safety.
  return original;
}
