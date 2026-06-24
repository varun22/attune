/**
 * app/(auth)/sign-in/page.tsx — Authentication screen shell.
 *
 * This is the M1 structural shell. The full magic-link / OAuth sign-in UI
 * is delivered in a later milestone. For now this provides:
 *   - Semantic HTML structure (main landmark, headings hierarchy)
 *   - Accessible, keyboard-reachable skeleton
 *   - Error parameter surfacing from the auth callback route
 *   - The correct route (/sign-in) that middleware redirects unauthenticated
 *     users to
 *
 * No secrets, no server-only imports. The full auth form will be a client
 * component using createSupabaseBrowserClient from lib/supabase/client.
 */

import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Sign In",
};

interface SignInPageProps {
  searchParams: Promise<{ error?: string }>;
}

export default async function SignInPage({ searchParams }: SignInPageProps) {
  const params = await searchParams;
  const error = params.error;

  return (
    <div
      style={{
        minHeight: "100dvh",
        backgroundColor: "var(--color-paper)",
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        padding: "2rem 1rem",
      }}
    >
      <main
        style={{ width: "100%", maxWidth: "22rem" }}
        aria-labelledby="sign-in-heading"
      >
        {/* Wordmark */}
        <div
          style={{
            marginBottom: "2rem",
            textAlign: "left",
          }}
        >
          <span
            style={{
              fontFamily: "var(--font-display)",
              fontSize: "var(--text-display-sm)",
              color: "var(--color-ink)",
              letterSpacing: "-0.01em",
            }}
          >
            ResuTailor
          </span>
        </div>

        {/* Heading */}
        <h1
          id="sign-in-heading"
          style={{
            fontFamily: "var(--font-display)",
            fontSize: "var(--text-display-md)",
            color: "var(--color-ink)",
            marginBottom: "0.5rem",
            fontWeight: 400,
          }}
        >
          Sign in
        </h1>
        <p
          style={{
            fontFamily: "var(--font-body)",
            fontSize: "var(--text-body-md)",
            color: "var(--color-ink-light)",
            marginBottom: "2rem",
          }}
        >
          Tailor your resume to any job description.
        </p>

        {/* Auth callback error notice */}
        {error && (
          <div
            role="alert"
            aria-live="assertive"
            style={{
              backgroundColor: "var(--color-error-bg)",
              border: "1px solid var(--color-error-red)",
              borderRadius: "var(--radius-md)",
              padding: "0.75rem 1rem",
              marginBottom: "1.5rem",
              color: "var(--color-error-red)",
              fontFamily: "var(--font-body)",
              fontSize: "var(--text-body-sm)",
            }}
          >
            {error === "auth_callback_missing_code"
              ? "Sign-in link is missing or expired. Please try again."
              : error === "auth_callback_exchange_failed"
                ? "Sign-in failed. Please request a new link."
                : "Something went wrong. Please try again."}
          </div>
        )}

        {/* Sign-in form placeholder — full implementation in a later milestone */}
        <div
          style={{
            backgroundColor: "var(--color-paper-dark)",
            border: "1px solid var(--color-ink-faint)",
            borderRadius: "var(--radius-md)",
            padding: "1.5rem",
          }}
          aria-label="Sign-in options"
        >
          <p
            style={{
              fontFamily: "var(--font-body)",
              fontSize: "var(--text-body-sm)",
              color: "var(--color-ink-light)",
              textAlign: "center",
              margin: 0,
            }}
          >
            Sign-in form — coming in the auth milestone.
          </p>
        </div>
      </main>
    </div>
  );
}
