/**
 * app/(auth)/sign-in/page.tsx — Authentication screen.
 *
 * Editorial layout: left-anchored wordmark and heading, email + password form.
 * The form lives in SignInForm.tsx (client component with Supabase auth:
 * password sign-in + sign-up; email verification is disabled for now).
 *
 * Auth callback errors are surfaced via the `error` query param set by
 * app/(auth)/callback/route.ts (the PKCE exchange used by OAuth, deferred).
 *
 * No secrets, no server-only imports. The form uses only NEXT_PUBLIC_* env vars
 * via createSupabaseBrowserClient.
 */

import type { Metadata } from "next";
import { SignInForm } from "@/components/SignInForm";

export const metadata: Metadata = {
  title: "Sign In",
};

interface SignInPageProps {
  searchParams: Promise<{ error?: string }>;
}

export default async function SignInPage({ searchParams }: SignInPageProps) {
  const params = await searchParams;
  const callbackError = params.error;

  return (
    <div
      style={{
        minHeight: "100dvh",
        backgroundColor: "var(--color-paper)",
        display: "grid",
        gridTemplateColumns: "1fr 1fr",
      }}
    >
      {/* ------------------------------------------------------------------ */}
      {/* Left — editorial branding column                                    */}
      {/* ------------------------------------------------------------------ */}
      <div
        aria-hidden="true"
        style={{
          backgroundColor: "var(--color-ink)",
          padding: "3rem",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
        }}
      >
        {/* Wordmark */}
        <span
          style={{
            fontFamily: "var(--font-display)",
            fontSize: "var(--text-display-sm)",
            color: "var(--color-paper)",
            letterSpacing: "-0.01em",
          }}
        >
          Attune
        </span>

        {/* Bottom editorial copy */}
        <div style={{ display: "flex", flexDirection: "column", gap: "0.75rem" }}>
          <div
            style={{
              width: "2rem",
              height: "2px",
              backgroundColor: "var(--color-amber)",
            }}
          />
          <p
            style={{
              fontFamily: "var(--font-display)",
              fontSize: "var(--text-display-md)",
              color: "var(--color-paper)",
              margin: 0,
              lineHeight: 1.2,
              letterSpacing: "-0.02em",
              fontWeight: 400,
              maxWidth: "20rem",
            }}
          >
            Attune your resume
            <br />
            to every role
            <br />
            you apply to.
          </p>
          <p
            style={{
              fontFamily: "var(--font-body)",
              fontSize: "var(--text-body-sm)",
              color: "var(--color-paper-dark)",
              margin: 0,
              lineHeight: 1.6,
              maxWidth: "22rem",
            }}
          >
            Paste in your LaTeX resume and the job posting. We reword it to fit
            the role and hand back a polished PDF — the exact layout you
            designed, ready in under a minute.
          </p>
        </div>
      </div>

      {/* ------------------------------------------------------------------ */}
      {/* Right — sign-in form                                                */}
      {/* ------------------------------------------------------------------ */}
      <main
        aria-labelledby="sign-in-heading"
        style={{
          padding: "3rem",
          display: "flex",
          flexDirection: "column",
          justifyContent: "center",
          maxWidth: "28rem",
          margin: "0 auto",
          width: "100%",
        }}
      >
        <div style={{ marginBottom: "2rem" }}>
          <h1
            id="sign-in-heading"
            style={{
              fontFamily: "var(--font-display)",
              fontSize: "var(--text-display-md)",
              color: "var(--color-ink)",
              margin: "0 0 0.375rem",
              fontWeight: 400,
              letterSpacing: "-0.01em",
            }}
          >
            Welcome
          </h1>
          <p
            style={{
              fontFamily: "var(--font-body)",
              fontSize: "var(--text-body-md)",
              color: "var(--color-ink-light)",
              margin: 0,
              lineHeight: 1.5,
            }}
          >
            Sign in to Attune, or create an account to get started.
          </p>
        </div>

        {/* Auth callback error notice */}
        {callbackError && (
          <div
            role="alert"
            aria-live="assertive"
            style={{
              backgroundColor: "var(--color-error-bg)",
              border: "1px solid var(--color-error-red)",
              borderLeft: "3px solid var(--color-error-red)",
              borderRadius: "var(--radius-md)",
              padding: "0.625rem 0.875rem",
              marginBottom: "1.5rem",
              color: "var(--color-error-red)",
              fontFamily: "var(--font-body)",
              fontSize: "var(--text-body-sm)",
              lineHeight: 1.5,
            }}
          >
            {callbackError === "auth_callback_missing_code"
              ? "Sign-in could not be completed. Please try again."
              : callbackError === "auth_callback_exchange_failed"
                ? "Sign-in failed. Please try again."
                : "Something went wrong. Please try again."}
          </div>
        )}

        <SignInForm />
      </main>
    </div>
  );
}
