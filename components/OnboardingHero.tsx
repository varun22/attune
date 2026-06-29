/**
 * components/OnboardingHero.tsx
 *
 * First-run welcome hero shown at the top of the dashboard for brand-new users
 * (zero base resumes AND zero tailorings, not yet dismissed). Explains Attune's
 * core loop, points users without a LaTeX résumé to a template, and can be
 * skipped.
 *
 * Presentational only — visibility is decided by the parent (DashboardClient)
 * via shouldShowOnboarding(); this component just renders and calls back.
 *
 * Identity (PLAN §5.5): warm paper ground, single amber accent, restrained
 * radius/shadow. No glassy/gradient/centered card.
 */

"use client";

// Where "Start from a template" sends users who don't have a LaTeX résumé yet.
const TEMPLATE_GALLERY_URL = "https://www.overleaf.com/gallery/tagged/cv";

interface OnboardingHeroProps {
  /** Open the inline "Add base resume" form (and scroll it into view). */
  onAddResume: () => void;
  /** Dismiss the hero (persisted so it doesn't re-appear). */
  onSkip: () => void;
}

const STEPS: string[] = [
  "Save a LaTeX résumé as a base.",
  "Paste in a job description.",
  "Get a tailored PDF — same layout, wording tuned to the role.",
];

export function OnboardingHero({ onAddResume, onSkip }: OnboardingHeroProps) {
  return (
    <section
      aria-labelledby="onboarding-heading"
      style={{
        position: "relative",
        backgroundColor: "var(--color-paper)",
        border: "1px solid var(--color-ink-faint)",
        borderRadius: "var(--radius-md)",
        boxShadow: "var(--shadow-card)",
        padding: "1.75rem 2rem",
        display: "flex",
        flexDirection: "column",
        gap: "1.25rem",
        overflow: "hidden",
      }}
    >
      {/* Amber accent bar down the left edge */}
      <div
        aria-hidden="true"
        style={{
          position: "absolute",
          top: 0,
          left: 0,
          bottom: 0,
          width: "3px",
          backgroundColor: "var(--color-amber)",
        }}
      />

      <div style={{ display: "flex", flexDirection: "column", gap: "0.375rem" }}>
        <h2
          id="onboarding-heading"
          style={{
            fontFamily: "var(--font-display)",
            fontSize: "var(--text-display-sm)",
            color: "var(--color-ink)",
            margin: 0,
            fontWeight: 400,
            letterSpacing: "-0.01em",
          }}
        >
          Welcome to Attune
        </h2>
        <p
          style={{
            fontFamily: "var(--font-body)",
            fontSize: "var(--text-body-sm)",
            color: "var(--color-ink-light)",
            margin: 0,
            lineHeight: 1.5,
          }}
        >
          Three steps to your first tailored résumé.
        </p>
      </div>

      {/* Steps */}
      <ol
        style={{
          listStyle: "none",
          margin: 0,
          padding: 0,
          display: "flex",
          flexDirection: "column",
          gap: "0.625rem",
        }}
      >
        {STEPS.map((step, i) => (
          <li
            key={i}
            style={{
              display: "flex",
              alignItems: "flex-start",
              gap: "0.75rem",
              fontFamily: "var(--font-body)",
              fontSize: "var(--text-body-md)",
              color: "var(--color-ink)",
              lineHeight: 1.45,
            }}
          >
            <span
              aria-hidden="true"
              style={{
                flexShrink: 0,
                width: "1.375rem",
                height: "1.375rem",
                borderRadius: "50%",
                backgroundColor: "var(--color-amber)",
                color: "var(--color-ink)",
                fontSize: "var(--text-body-xs)",
                fontWeight: 600,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                marginTop: "0.05rem",
              }}
            >
              {i + 1}
            </span>
            <span>{step}</span>
          </li>
        ))}
      </ol>

      {/* Actions */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          flexWrap: "wrap",
          gap: "1rem",
        }}
      >
        <button
          type="button"
          onClick={onAddResume}
          style={{
            padding: "0.5rem 1.25rem",
            backgroundColor: "var(--color-amber)",
            color: "var(--color-ink)",
            fontFamily: "var(--font-body)",
            fontSize: "var(--text-body-sm)",
            fontWeight: 500,
            borderRadius: "var(--radius-md)",
            border: "none",
            cursor: "pointer",
            transition: "background-color 0.12s",
          }}
          onMouseEnter={(e) => { e.currentTarget.style.backgroundColor = "var(--color-amber-light)"; }}
          onMouseLeave={(e) => { e.currentTarget.style.backgroundColor = "var(--color-amber)"; }}
        >
          Add your résumé
        </button>

        <button
          type="button"
          onClick={onSkip}
          style={{
            background: "none",
            border: "none",
            padding: "0.25rem",
            fontFamily: "var(--font-body)",
            fontSize: "var(--text-body-sm)",
            color: "var(--color-ink-light)",
            cursor: "pointer",
            textDecoration: "underline",
            textUnderlineOffset: "2px",
          }}
        >
          Skip
        </button>
      </div>

      {/* No-LaTeX escape hatch */}
      <p
        style={{
          fontFamily: "var(--font-body)",
          fontSize: "var(--text-body-xs)",
          color: "var(--color-ink-light)",
          margin: 0,
          lineHeight: 1.5,
        }}
      >
        Don&rsquo;t have a LaTeX résumé yet?{" "}
        <a
          href={TEMPLATE_GALLERY_URL}
          target="_blank"
          rel="noopener noreferrer"
          style={{ color: "var(--color-amber-dim)", fontWeight: 500 }}
        >
          Start from a template ↗
        </a>
      </p>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Visibility predicate (pure — unit-tested in tests/components/)
// ---------------------------------------------------------------------------

export interface OnboardingVisibilityArgs {
  basesLoading: boolean;
  historyLoading: boolean;
  basesError: string | null;
  historyError: string | null;
  baseResumeCount: number;
  tailoringCount: number;
  dismissed: boolean;
}

/**
 * Show the welcome hero only once BOTH dashboard fetches have resolved without
 * error and the user has no base resumes and no tailorings — and hasn't
 * dismissed it. Gating on "resolved + no error" avoids a flash-then-hide and
 * avoids showing it when we can't confirm the data is actually empty.
 */
export function shouldShowOnboarding(args: OnboardingVisibilityArgs): boolean {
  return (
    !args.basesLoading &&
    !args.historyLoading &&
    args.basesError === null &&
    args.historyError === null &&
    args.baseResumeCount === 0 &&
    args.tailoringCount === 0 &&
    !args.dismissed
  );
}
