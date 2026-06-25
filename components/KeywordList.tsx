/**
 * components/KeywordList.tsx
 *
 * Keyword analysis display for the tailoring result right panel.
 *
 * Exports:
 *   KeywordGroup  — a labelled group of keyword badges in a given visual variant.
 *   KeywordScore  — a coverage score meter (0–100) with accessible role="meter".
 *
 * Variants:
 *   "integrated" — amber accent badges (the wins: newly woven-in keywords).
 *   "present"    — muted/subtle badges (already in the base resume; not new).
 *   "missing"    — outline/ghost badges (relevant keywords not yet covered; gaps).
 *
 * Accessible: each group uses a <ul> with aria-labelledby pointing at the group
 * heading rendered inside KeywordGroup. The score meter carries role="meter" and
 * aria-valuenow/min/max per ARIA spec.
 */

"use client";

// ---------------------------------------------------------------------------
// KeywordScore — coverage meter
// ---------------------------------------------------------------------------

interface KeywordScoreProps {
  score: number; // 0–100
}

export function KeywordScore({ score }: KeywordScoreProps) {
  const clamped = Math.max(0, Math.min(100, Math.round(score)));

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "0.375rem" }}>
      {/* Label row */}
      <div
        style={{
          display: "flex",
          alignItems: "baseline",
          justifyContent: "space-between",
          gap: "0.5rem",
        }}
      >
        <span
          style={{
            fontFamily: "var(--font-body)",
            fontSize: "var(--text-body-xs)",
            fontWeight: 600,
            color: "var(--color-ink-light)",
            textTransform: "uppercase",
            letterSpacing: "0.07em",
          }}
        >
          Keyword coverage
        </span>
        <span
          aria-hidden="true"
          style={{
            fontFamily: "var(--font-body)",
            fontSize: "var(--text-body-xs)",
            fontWeight: 600,
            color: "var(--color-ink)",
          }}
        >
          {clamped}/100
        </span>
      </div>

      {/* Meter bar — role="meter" per ARIA */}
      <div
        role="meter"
        aria-valuenow={clamped}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label={`Keyword coverage score: ${clamped} out of 100`}
        style={{
          width: "100%",
          height: "4px",
          backgroundColor: "var(--color-paper-dark)",
          borderRadius: "2px",
          overflow: "hidden",
          position: "relative",
        }}
      >
        <div
          aria-hidden="true"
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            height: "100%",
            width: `${clamped}%`,
            backgroundColor: "var(--color-amber)",
            borderRadius: "2px",
            transition: "width 0.4s ease",
          }}
        />
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// KeywordGroup — a labelled group of keyword badges
// ---------------------------------------------------------------------------

export type KeywordGroupVariant = "integrated" | "present" | "missing";

interface KeywordGroupProps {
  /** Unique id used for aria-labelledby on the badge list */
  headingId: string;
  label: string;
  keywords: string[];
  variant: KeywordGroupVariant;
}

/**
 * Badge visual styles per variant.
 * "integrated" — amber-bordered, amber text on paper bg: the wins.
 * "present"    — faint border, muted ink text: already there, de-emphasised.
 * "missing"    — dashed faint border, muted text: informational gap signal.
 */
function badgeStyle(variant: KeywordGroupVariant): React.CSSProperties {
  switch (variant) {
    case "integrated":
      return {
        backgroundColor: "var(--color-paper)",
        border: "1px solid var(--color-amber)",
        color: "var(--color-amber-dim)",
        fontWeight: 500,
      };
    case "present":
      return {
        backgroundColor: "transparent",
        border: "1px solid var(--color-ink-faint)",
        color: "var(--color-ink-light)",
        fontWeight: 400,
      };
    case "missing":
      return {
        backgroundColor: "transparent",
        border: "1px dashed var(--color-ink-faint)",
        color: "var(--color-ink-faint)",
        fontWeight: 400,
      };
  }
}

export function KeywordGroup({ headingId, label, keywords, variant }: KeywordGroupProps) {
  // Hide the group entirely when the array is empty.
  if (keywords.length === 0) return null;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "0.375rem" }}>
      {/* Group heading — used by aria-labelledby on the list */}
      <p
        id={headingId}
        style={{
          fontFamily: "var(--font-body)",
          fontSize: "var(--text-body-xs)",
          color: "var(--color-ink-light)",
          fontWeight: 500,
          margin: 0,
          letterSpacing: "0.01em",
        }}
      >
        {label}
      </p>

      <ul
        aria-labelledby={headingId}
        style={{
          listStyle: "none",
          margin: 0,
          padding: 0,
          display: "flex",
          flexDirection: "column",
          gap: "0.3rem",
        }}
      >
        {keywords.map((kw) => (
          <li
            key={kw}
            style={{
              display: "inline-block",
              padding: "0.2rem 0.5rem",
              borderRadius: "var(--radius-sm)",
              fontFamily: "var(--font-body)",
              fontSize: "var(--text-body-xs)",
              lineHeight: 1.4,
              letterSpacing: "0.01em",
              ...badgeStyle(variant),
            }}
          >
            {kw}
          </li>
        ))}
      </ul>
    </div>
  );
}

// ---------------------------------------------------------------------------
// KeywordList — legacy export retained for any remaining callers.
// Renders a flat list of keywords as amber-accent badges (integrated style).
// ---------------------------------------------------------------------------

interface KeywordListProps {
  keywords: string[];
  /** ID of the heading element that labels this list (for aria-labelledby) */
  labelledById?: string;
}

export function KeywordList({ keywords, labelledById }: KeywordListProps) {
  if (keywords.length === 0) {
    return (
      <p
        style={{
          fontFamily: "var(--font-body)",
          fontSize: "var(--text-body-sm)",
          color: "var(--color-ink-light)",
          margin: 0,
        }}
      >
        No keywords extracted.
      </p>
    );
  }

  return (
    <ul
      aria-labelledby={labelledById}
      style={{
        listStyle: "none",
        margin: 0,
        padding: 0,
        display: "flex",
        flexDirection: "column",
        gap: "0.375rem",
      }}
    >
      {keywords.map((kw) => (
        <li
          key={kw}
          style={{
            display: "inline-block",
            padding: "0.25rem 0.5rem",
            backgroundColor: "var(--color-paper)",
            border: "1px solid var(--color-amber)",
            borderRadius: "var(--radius-sm)",
            fontFamily: "var(--font-body)",
            fontSize: "var(--text-body-xs)",
            fontWeight: 500,
            color: "var(--color-amber-dim)",
            lineHeight: 1.4,
            letterSpacing: "0.01em",
          }}
        >
          {kw}
        </li>
      ))}
    </ul>
  );
}
