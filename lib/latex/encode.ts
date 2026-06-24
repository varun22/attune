/**
 * lib/latex/encode.ts — Structural backslash encoding (M4, Invariant §5.1).
 *
 * ## Why this exists
 *
 * LLMs sometimes corrupt backslashes in text they rewrite — dropping them,
 * doubling them, or interpreting `\textbf` as an escape sequence. This is a
 * structural problem: no amount of prompt instruction reliably prevents it when
 * the model is touching text that contains literal `\` characters.
 *
 * The solution is structural: before every model call we replace `\` with a
 * sentinel token that the model treats as ordinary text, and after the call we
 * decode it back. The model never sees `\` — it sees the sentinel — so it
 * cannot corrupt it.
 *
 * ## Encoding scheme
 *
 * We need a sentinel that:
 *   1. Never occurs naturally in LaTeX source (or in the model's output for
 *      rewritten prose).
 *   2. Survives text transport (HTTP, JSON, LLM tokenisation) without being
 *      stripped or normalised.
 *   3. Can itself be escaped so the mapping is perfectly invertible.
 *
 * ### Sentinel choice: U+27E6 MATHEMATICAL LEFT WHITE SQUARE BRACKET `⟦`
 *
 * We use `⟦` (U+27E6) as the sentinel. Rationale:
 *
 *   - It is a printable, assigned BMP code unit — no transport layer strips it.
 *     C0 control characters (like the old BEL, 0x07) can be silently dropped by
 *     LLM APIs, HTTP chunking, or JSON serialisers. A dropped sentinel turns a
 *     token into a bare letter with NO parse error, silently losing a backslash.
 *     A printable BMP character is safe through all standard text pipelines.
 *   - It never appears in LaTeX resume source. LaTeX uses only ASCII for
 *     commands and structure; prose content rarely uses mathematical brackets.
 *   - It is not on any standard keyboard and not produced by common IMEs, so it
 *     will not appear in a candidate's prose or in a job description.
 *   - It is a single UTF-16 code unit (BMP), so `String.prototype.replaceAll`
 *     and `.length` behave identically to ASCII — no surrogate-pair edge cases.
 *
 * ### Sentinel-prefix 2-char tokens (non-overlapping, self-delimiting)
 *
 * Each token is exactly 2 characters: the sentinel S followed by one
 * distinguishing character. Tokens always START with S and never share a
 * boundary, so they cannot overlap.
 *
 *   Token for `\`  →  S + `B`  (i.e. `⟦B`)
 *   Token for S    →  S + `E`  (i.e. `⟦E`)
 *
 * ### Encoding (order matters)
 *
 *   Step 1 — escape any sentinel in the input FIRST:
 *     S  →  `⟦E`
 *
 *   Step 2 — encode every backslash:
 *     `\`  →  `⟦B`
 *
 * ### Decoding (reverse order)
 *
 *   Step 1 — restore backslashes from BKSL tokens:
 *     `⟦B`  →  `\`
 *
 *   Step 2 — restore sentinel chars from ESC tokens:
 *     `⟦E`  →  S
 *
 * ### Why decoding is unambiguous
 *
 * Both tokens start with S and differ only in the 2nd character (`B` vs `E`).
 * Since both token chars are consumed atomically (left-to-right `replaceAll`),
 * no token can straddle another. Crucially, replacing `⟦B`→`\` cannot
 * synthesize a new `⟦E` because `\` ≠ S, so the second decode step never
 * sees a spurious ESC token introduced by the first step. Therefore
 * `decode(encode(x)) === x` for ALL x.
 *
 * ### Invariant: encoded output contains no literal backslash
 *
 * After encoding, the only `⟦` occurrences are token prefixes. The model
 * sees no `\` and cannot corrupt it.
 *
 * ## What this is NOT
 *
 * This is NOT a `fixSpuriousEscapes()` pass. It does not repair anything.
 * It is applied BEFORE the model call and reversed AFTER — the model never
 * sees a backslash. There is no post-hoc cleanup step.
 *
 * // Orphaned-sentinel guard: implemented as `assertNoOrphanSentinels()` below.
 * // Any bare ⟦ in model output NOT immediately followed by B or E indicates a
 * // corrupted token — the model split a 2-char token or dropped its second char.
 * // This is caught before decode() in the provider layer; on detection it throws
 * // `SentinelIntegrityError`, which the route catches and bounded-retries (≤2).
 */

/**
 * The sentinel character — U+27E6 MATHEMATICAL LEFT WHITE SQUARE BRACKET `⟦`.
 *
 * Exported so the prompt builder and tests reference this single source of truth
 * rather than hard-coding the character or its code point.
 *
 * Choice rationale: printable BMP character, transport-safe, never appears in
 * LaTeX resume source or common prose, not on any standard keyboard.
 */
export const SENTINEL = "⟦"; // ⟦

/**
 * The 2-char token that replaces each backslash during encoding.
 * Sentinel-prefix scheme: S followed by 'B'.
 * Encoded form: ⟦B
 */
export const BKSL_TOKEN = `${SENTINEL}B`;

/**
 * The 2-char token that stands for the sentinel character itself.
 * Applied before the backslash step so sentinel chars in the input survive.
 * Encoded form: ⟦E
 */
export const ESC_TOKEN = `${SENTINEL}E`;

/**
 * encode — replace every `\` with the BKSL sentinel token.
 *
 * The sentinel character itself (if it appears in the input) is first replaced
 * with ESC_TOKEN to ensure round-trip invertibility.
 *
 * This MUST be called on every span's text immediately before building the
 * model prompt. The model then rewrites the encoded text. decode() MUST be
 * called on every rewritten span immediately after parsing the model output.
 *
 * @param text  Raw span text (may contain `\`, inline commands, etc.)
 * @returns     Encoded text safe to hand to the model. Contains no literal `\`.
 */
export function encode(text: string): string {
  // Step 1: escape any bare sentinel chars so they survive Step 2's decode.
  const step1 = text.replaceAll(SENTINEL, ESC_TOKEN);
  // Step 2: replace every backslash with the BKSL token.
  const step2 = step1.replaceAll("\\", BKSL_TOKEN);
  return step2;
}

/**
 * decode — restore the original text after the model has rewritten it.
 *
 * Reverses encode() in the opposite order.
 *
 * @param text  Model-returned text (contains BKSL and possibly ESC tokens).
 * @returns     Original text with real backslashes restored.
 */
export function decode(text: string): string {
  // Step 1: restore backslashes from BKSL tokens.
  const step1 = text.replaceAll(BKSL_TOKEN, "\\");
  // Step 2: restore sentinel chars from ESC tokens.
  const step2 = step1.replaceAll(ESC_TOKEN, SENTINEL);
  return step2;
}

// ---------------------------------------------------------------------------
// Orphaned-sentinel integrity guard (M6, Part B)
// ---------------------------------------------------------------------------

/**
 * SentinelIntegrityError — thrown when the model's raw output contains an
 * orphaned sentinel character: a `⟦` NOT immediately followed by `B` or `E`.
 *
 * In well-formed encoded text every `⟦` is a 2-char token prefix:
 *   `⟦B` — encodes a LaTeX backslash
 *   `⟦E` — encodes the sentinel character itself
 *
 * A bare/orphaned `⟦` means the model corrupted a token — it split the 2-char
 * sequence, dropped the second character, or inserted whitespace between the
 * two characters. This is a backslash-corruption signature that cannot be
 * silently decoded: the best action is to retry the tailor call.
 *
 * This is a separate error class from ParseError so the route can catch it
 * independently and run its own bounded retry loop.
 */
export class SentinelIntegrityError extends Error {
  constructor(
    /** Zero-based index of the first orphaned sentinel in the text. */
    public readonly orphanIndex: number,
    /** Short excerpt around the orphan (at most 40 chars, no resume content beyond proximity) */
    public readonly excerpt: string,
  ) {
    super(
      `Orphaned sentinel at index ${orphanIndex}: model corrupted a sentinel token. ` +
        `Context: "${excerpt}"`,
    );
    this.name = "SentinelIntegrityError";
  }
}

/**
 * assertNoOrphanSentinels — scan `text` for any sentinel char (⟦) that is
 * NOT immediately followed by exactly `B` or `E`.
 *
 * Call this on the raw (still-encoded) model output BEFORE calling decode().
 *
 * Well-formed token sequences:
 *   `⟦B` — encodes a backslash → always safe
 *   `⟦E` — encodes the sentinel itself → always safe
 *
 * Orphan patterns (all trigger this guard):
 *   - Bare `⟦` at end-of-string (nothing after it)
 *   - `⟦` followed by any character other than `B` or `E`
 *   - `⟦` followed by whitespace (model inserted a space between the two chars)
 *
 * @param text  Raw model output to check (must be the encoded form — i.e. the
 *              string that will be passed to decode()). NOT decoded text.
 * @throws      SentinelIntegrityError if any orphaned sentinel is found.
 */
export function assertNoOrphanSentinels(text: string): void {
  for (let i = 0; i < text.length; i++) {
    if (text[i] === SENTINEL) {
      const next = text[i + 1]; // undefined if at end-of-string
      if (next !== "B" && next !== "E") {
        // Capture a small excerpt around the problem (never full resume content).
        const start = Math.max(0, i - 10);
        const end = Math.min(text.length, i + 20);
        const excerpt = text.slice(start, end);
        throw new SentinelIntegrityError(i, excerpt);
      }
      // Skip the second character of the token — it is already validated.
      i++;
    }
  }
}
