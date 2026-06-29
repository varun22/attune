/**
 * components/SignInForm.tsx
 *
 * Email + password authentication, plus Google OAuth.
 *
 * Two modes, toggled at the top of the form:
 *   - "signin"  — returning user: signInWithPassword → into the app.
 *   - "signup"  — new user: signUp with email + password → into the app.
 *
 * "Continue with Google" (signInWithOAuth) sits above both modes. It redirects
 * to Google and returns via /callback, which exchanges the PKCE code. Requires
 * the Google provider enabled in the Supabase dashboard (client id/secret +
 * redirect URLs allowlisted).
 *
 * Email verification (a 6-digit code sent on sign-up) is intentionally
 * DISABLED for now — see the commented "Email verification" block at the
 * bottom of this file to re-enable it later (alongside the forgot-password
 * flow). With verification off, sign-up logs the user straight in, which
 * requires "Confirm email" to be OFF in the Supabase Auth settings.
 *
 * The session cookies are written by the @supabase/ssr browser client; after a
 * successful sign-in we do a hard navigation so the middleware picks up the
 * fresh cookies on the next request.
 *
 * Uses createSupabaseBrowserClient (NEXT_PUBLIC_* only — safe in "use client").
 * No secrets referenced here.
 */

"use client";

import { useState, useCallback } from "react";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";

type Mode = "signin" | "signup";

// Where to land after a successful sign-in. The dashboard is the behind-auth
// home (base resumes + recent tailorings).
const POST_AUTH_DEST = "/dashboard";
const MIN_PASSWORD_LENGTH = 8;

// ---------------------------------------------------------------------------
// Shared field styling (mirrors the rest of the app's editorial form look)
// ---------------------------------------------------------------------------

const labelStyle: React.CSSProperties = {
  display: "block",
  fontFamily: "var(--font-body)",
  fontSize: "var(--text-body-xs)",
  fontWeight: 600,
  color: "var(--color-ink-light)",
  textTransform: "uppercase",
  letterSpacing: "0.07em",
  marginBottom: "0.375rem",
};

function inputStyle(opts: { error?: boolean; disabled?: boolean }): React.CSSProperties {
  return {
    width: "100%",
    padding: "0.625rem 0.75rem",
    fontFamily: "var(--font-body)",
    fontSize: "var(--text-body-md)",
    color: "var(--color-ink)",
    backgroundColor: opts.disabled ? "var(--color-paper-dark)" : "var(--color-paper)",
    border: `1px solid ${opts.error ? "var(--color-error-red)" : "var(--color-ink-faint)"}`,
    borderRadius: "var(--radius-md)",
    outline: "none",
    transition: "border-color 0.12s",
    opacity: opts.disabled ? 0.7 : 1,
  };
}

function submitStyle(disabled: boolean): React.CSSProperties {
  return {
    width: "100%",
    padding: "0.625rem 1rem",
    backgroundColor: disabled ? "var(--color-ink-faint)" : "var(--color-amber)",
    color: disabled ? "var(--color-paper)" : "var(--color-ink)",
    fontFamily: "var(--font-body)",
    fontSize: "var(--text-body-md)",
    fontWeight: 500,
    borderRadius: "var(--radius-md)",
    border: "none",
    cursor: disabled ? "not-allowed" : "pointer",
    transition: "background-color 0.12s",
    letterSpacing: "0.01em",
  };
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export function SignInForm() {
  const [mode, setMode] = useState<Mode>("signin");

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const goToApp = useCallback(() => {
    // Hard navigation so the middleware sees the freshly-set session cookies.
    window.location.assign(POST_AUTH_DEST);
  }, []);

  const switchMode = useCallback((next: Mode) => {
    setMode(next);
    setError(null);
    setNotice(null);
    setPassword("");
  }, []);

  // -------------------------------------------------------------------------
  // Sign in (returning user)
  // -------------------------------------------------------------------------
  const handleSignIn = useCallback(async () => {
    const trimmedEmail = email.trim();
    if (!trimmedEmail || !password) {
      setError("Please enter your email and password.");
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      const supabase = createSupabaseBrowserClient();
      const { error: signInError } = await supabase.auth.signInWithPassword({
        email: trimmedEmail,
        password,
      });
      if (signInError) {
        // Keep the message generic — do not reveal whether the email exists.
        setError("Incorrect email or password.");
        setSubmitting(false);
        return;
      }
      goToApp();
    } catch {
      setError("Something went wrong. Please try again.");
      setSubmitting(false);
    }
  }, [email, password, goToApp]);

  // -------------------------------------------------------------------------
  // Sign up (new user)
  // -------------------------------------------------------------------------
  const handleSignUp = useCallback(async () => {
    const trimmedEmail = email.trim();
    if (!trimmedEmail) {
      setError("Please enter your email address.");
      return;
    }
    if (password.length < MIN_PASSWORD_LENGTH) {
      setError(`Password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      const supabase = createSupabaseBrowserClient();
      const { data, error: signUpError } = await supabase.auth.signUp({
        email: trimmedEmail,
        password,
      });
      if (signUpError) {
        setError(
          signUpError.message === "User already registered"
            ? "An account with this email already exists. Sign in instead."
            : "Could not create your account. Please try again.",
        );
        setSubmitting(false);
        return;
      }

      // Supabase returns an obfuscated user with no identities when the email is
      // already registered (enumeration-safe). Treat that as "already exists".
      if (data.user && data.user.identities && data.user.identities.length === 0) {
        setError("An account with this email already exists. Sign in instead.");
        setSubmitting(false);
        return;
      }

      // With email verification disabled, signUp returns a session — go in.
      if (data.session) {
        goToApp();
        return;
      }

      // No session: "Confirm email" is still enabled in Supabase. Until the
      // verification flow is re-enabled, fall back to signing in.
      setSubmitting(false);
      setNotice("Account created. You can sign in now.");
      switchMode("signin");
      setEmail(trimmedEmail);
    } catch {
      setError("Something went wrong. Please try again.");
      setSubmitting(false);
    }
  }, [email, password, goToApp, switchMode]);

  const handleSubmit = useCallback(
    (e: React.FormEvent<HTMLFormElement>) => {
      e.preventDefault();
      if (submitting) return;
      return mode === "signin" ? handleSignIn() : handleSignUp();
    },
    [submitting, mode, handleSignIn, handleSignUp],
  );

  // -------------------------------------------------------------------------
  // Google OAuth — works for both sign in and sign up. signInWithOAuth redirects
  // the browser to Google; on return, /callback exchanges the PKCE code and
  // lands the user on the dashboard. Requires the Google provider to be enabled
  // in the Supabase dashboard (client id/secret + redirect URLs allowlisted).
  // -------------------------------------------------------------------------
  const handleGoogle = useCallback(async () => {
    if (submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const supabase = createSupabaseBrowserClient();
      const { error: oauthError } = await supabase.auth.signInWithOAuth({
        provider: "google",
        options: { redirectTo: `${window.location.origin}/callback` },
      });
      if (oauthError) {
        setError("Could not start Google sign-in. Please try again.");
        setSubmitting(false);
      }
      // On success the browser navigates away to Google — nothing more to do.
    } catch {
      setError("Something went wrong. Please try again.");
      setSubmitting(false);
    }
  }, [submitting]);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "1.25rem" }}>
      {/* Google OAuth — applies to both sign in and sign up */}
      <button
        type="button"
        onClick={handleGoogle}
        disabled={submitting}
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          gap: "0.625rem",
          width: "100%",
          padding: "0.625rem 1rem",
          backgroundColor: "var(--color-paper)",
          color: "var(--color-ink)",
          fontFamily: "var(--font-body)",
          fontSize: "var(--text-body-md)",
          fontWeight: 500,
          border: "1px solid var(--color-ink-faint)",
          borderRadius: "var(--radius-md)",
          cursor: submitting ? "not-allowed" : "pointer",
          opacity: submitting ? 0.7 : 1,
          transition: "border-color 0.12s",
        }}
        onMouseEnter={(e) => { if (!submitting) e.currentTarget.style.borderColor = "var(--color-ink-light)"; }}
        onMouseLeave={(e) => { e.currentTarget.style.borderColor = "var(--color-ink-faint)"; }}
      >
        <GoogleIcon />
        Continue with Google
      </button>

      {/* "or" divider */}
      <div aria-hidden="true" style={{ display: "flex", alignItems: "center", gap: "0.75rem" }}>
        <span style={{ flex: 1, height: "1px", backgroundColor: "var(--color-paper-dark)" }} />
        <span style={{ fontFamily: "var(--font-body)", fontSize: "var(--text-body-xs)", color: "var(--color-ink-light)", textTransform: "uppercase", letterSpacing: "0.06em" }}>
          or
        </span>
        <span style={{ flex: 1, height: "1px", backgroundColor: "var(--color-paper-dark)" }} />
      </div>

      {/* Mode toggle */}
      <div role="tablist" aria-label="Sign in or create an account" style={{ display: "flex", gap: "0.25rem", padding: "0.25rem", backgroundColor: "var(--color-paper-dark)", borderRadius: "var(--radius-md)" }}>
        {(["signin", "signup"] as Mode[]).map((m) => {
          const active = mode === m;
          return (
            <button
              key={m}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => switchMode(m)}
              style={{
                flex: 1,
                padding: "0.5rem 0.75rem",
                fontFamily: "var(--font-body)",
                fontSize: "var(--text-body-sm)",
                fontWeight: 500,
                color: active ? "var(--color-ink)" : "var(--color-ink-light)",
                backgroundColor: active ? "var(--color-paper)" : "transparent",
                border: "none",
                borderRadius: "var(--radius-sm)",
                cursor: "pointer",
                boxShadow: active ? "var(--shadow-card)" : "none",
                transition: "background-color 0.12s, color 0.12s",
              }}
            >
              {m === "signin" ? "Sign in" : "Create account"}
            </button>
          );
        })}
      </div>

      {notice && !error && (
        <div role="status" aria-live="polite" style={{ fontFamily: "var(--font-body)", fontSize: "var(--text-body-sm)", color: "var(--color-success)" }}>
          {notice}
        </div>
      )}

      <form onSubmit={handleSubmit} noValidate style={{ display: "flex", flexDirection: "column", gap: "1rem" }}>
        <div>
          <label htmlFor="email-input" style={labelStyle}>
            Email address
          </label>
          <input
            id="email-input"
            type="email"
            name="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@example.com"
            disabled={submitting}
            aria-required="true"
            aria-describedby={error ? "auth-error" : undefined}
            autoComplete="email"
            autoFocus
            style={inputStyle({ error: !!error, disabled: submitting })}
          />
        </div>

        <div>
          <label htmlFor="password-input" style={labelStyle}>
            Password
          </label>
          <div style={{ position: "relative" }}>
            <input
              id="password-input"
              type={showPassword ? "text" : "password"}
              name="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={mode === "signup" ? `At least ${MIN_PASSWORD_LENGTH} characters` : "Your password"}
              disabled={submitting}
              aria-required="true"
              aria-describedby={error ? "auth-error" : mode === "signup" ? "password-hint" : undefined}
              autoComplete={mode === "signup" ? "new-password" : "current-password"}
              style={{ ...inputStyle({ error: !!error, disabled: submitting }), paddingRight: "3.5rem" }}
            />
            <button
              type="button"
              onClick={() => setShowPassword((s) => !s)}
              aria-label={showPassword ? "Hide password" : "Show password"}
              style={{
                position: "absolute",
                top: "50%",
                right: "0.5rem",
                transform: "translateY(-50%)",
                background: "none",
                border: "none",
                padding: "0.25rem 0.375rem",
                fontFamily: "var(--font-body)",
                fontSize: "var(--text-body-xs)",
                fontWeight: 600,
                textTransform: "uppercase",
                letterSpacing: "0.06em",
                color: "var(--color-ink-light)",
                cursor: "pointer",
              }}
            >
              {showPassword ? "Hide" : "Show"}
            </button>
          </div>
          {mode === "signup" && (
            <p id="password-hint" style={{ fontFamily: "var(--font-body)", fontSize: "var(--text-body-xs)", color: "var(--color-ink-light)", marginTop: "0.375rem", lineHeight: 1.4 }}>
              At least {MIN_PASSWORD_LENGTH} characters.
            </p>
          )}
        </div>

        {error && <ErrorBox message={error} />}

        <button type="submit" disabled={submitting} aria-busy={submitting} style={submitStyle(submitting)}
          onMouseEnter={(e) => { if (!submitting) e.currentTarget.style.backgroundColor = "var(--color-amber-light)"; }}
          onMouseLeave={(e) => { if (!submitting) e.currentTarget.style.backgroundColor = "var(--color-amber)"; }}
        >
          {submitting
            ? mode === "signin" ? "Signing in…" : "Creating account…"
            : mode === "signin" ? "Sign in" : "Create account"}
        </button>

        <p style={{ fontFamily: "var(--font-body)", fontSize: "var(--text-body-xs)", color: "var(--color-ink-light)", textAlign: "center", lineHeight: 1.5, margin: 0 }}>
          {mode === "signin" ? (
            <>New to Attune? <ModeSwitchLink onClick={() => switchMode("signup")}>Create an account</ModeSwitchLink>.</>
          ) : (
            <>Sign up with an email and password to get started.</>
          )}
        </p>
      </form>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Small presentational helpers
// ---------------------------------------------------------------------------

const linkButtonStyle: React.CSSProperties = {
  background: "none",
  border: "none",
  padding: 0,
  fontFamily: "var(--font-body)",
  fontSize: "var(--text-body-xs)",
  color: "var(--color-ink-light)",
  cursor: "pointer",
  textDecoration: "underline",
  textUnderlineOffset: "2px",
};

function GoogleIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 18 18" aria-hidden="true" style={{ flexShrink: 0 }}>
      <path fill="#4285F4" d="M17.64 9.2c0-.64-.06-1.25-.16-1.84H9v3.49h4.84a4.14 4.14 0 0 1-1.8 2.72v2.26h2.92c1.71-1.57 2.68-3.89 2.68-6.63z" />
      <path fill="#34A853" d="M9 18c2.43 0 4.47-.8 5.96-2.18l-2.92-2.26c-.81.54-1.84.86-3.04.86-2.34 0-4.32-1.58-5.03-3.7H.96v2.33A9 9 0 0 0 9 18z" />
      <path fill="#FBBC05" d="M3.97 10.72a5.4 5.4 0 0 1 0-3.44V4.95H.96a9 9 0 0 0 0 8.1l3.01-2.33z" />
      <path fill="#EA4335" d="M9 3.58c1.32 0 2.5.45 3.44 1.35l2.58-2.58A9 9 0 0 0 .96 4.95l3.01 2.33C4.68 5.16 6.66 3.58 9 3.58z" />
    </svg>
  );
}

function ModeSwitchLink({ onClick, children }: { onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" onClick={onClick} style={{ ...linkButtonStyle, fontSize: "inherit", color: "var(--color-amber-dim)" }}>
      {children}
    </button>
  );
}

function ErrorBox({ message }: { message: string }) {
  return (
    <div
      id="auth-error"
      role="alert"
      aria-live="assertive"
      style={{
        backgroundColor: "var(--color-error-bg)",
        border: "1px solid var(--color-error-red)",
        borderLeft: "3px solid var(--color-error-red)",
        borderRadius: "var(--radius-md)",
        padding: "0.5rem 0.75rem",
        color: "var(--color-error-red)",
        fontFamily: "var(--font-body)",
        fontSize: "var(--text-body-sm)",
        lineHeight: 1.5,
      }}
    >
      {message}
    </div>
  );
}

/* ===========================================================================
 * Email verification (DISABLED — re-enable with the forgot-password work)
 * ===========================================================================
 *
 * To restore the emailed 6-digit verification code on sign-up:
 *   1. In Supabase: enable "Confirm email" and add {{ .Token }} to the
 *      "Confirm signup" email template (so the email carries the code).
 *   2. Add a "verify" phase to the state machine and, when signUp returns no
 *      session, render the code-entry view below instead of the sign-in
 *      fallback in handleSignUp.
 *
 * const CODE_LENGTH = 6;
 * // state: const [code, setCode] = useState("");
 * //        const [phase, setPhase] = useState<"credentials" | "verify">("credentials");
 *
 * async function handleVerify() {
 *   const supabase = createSupabaseBrowserClient();
 *   const { error } = await supabase.auth.verifyOtp({
 *     email: email.trim(),
 *     token: code.trim(),
 *     type: "signup",
 *   });
 *   if (error) { setError("That code is incorrect or has expired."); return; }
 *   goToApp();
 * }
 *
 * async function handleResend() {
 *   const supabase = createSupabaseBrowserClient();
 *   await supabase.auth.resend({ type: "signup", email: email.trim() });
 * }
 *
 * // Verify-phase view: a single <input inputMode="numeric"
 * // autoComplete="one-time-code" maxLength={CODE_LENGTH}> bound to `code`,
 * // a "Verify & continue" submit calling handleVerify, plus "Resend code"
 * // and "Use a different email" actions.
 * =========================================================================== */
