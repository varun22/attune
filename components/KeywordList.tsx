/**
 * components/KeywordList.tsx
 *
 * Displays the array of keywords extracted from the tailoring pass.
 * Each keyword is a discrete badge — amber accent, aligned with the design
 * identity (no gradients, no glassy effects, restrained border-radius).
 *
 * Accessible: the list is a proper <ul> with role semantics, and each badge
 * is a <li>. The section heading is provided by the parent; this component
 * renders the list body only.
 */

"use client";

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
          color: "var(--color-ink-faint)",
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
