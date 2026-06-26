/**
 * components/SignInForm.tsx
 *
 * Email + password authentication.
 *
 * Two modes, toggled at the top of the form:
 *   - "signin"  — returning user: signInWithPassword → into the app.
 *   - "signup"  — new user: signUp with email + password → into the app.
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

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "1.25rem" }}>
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
