/**
 * components/SignInForm.tsx
 *
 * Magic-link sign-in form.
 *
 * State machine: idle → sending → sent | error
 *
 * Uses createSupabaseBrowserClient (safe from "use client" — only references
 * NEXT_PUBLIC_* env vars). No secrets referenced here.
 */

"use client";

import { useState, useCallback } from "react";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";

type FormState = "idle" | "sending" | "sent" | "error";

export function SignInForm() {
  const [email, setEmail] = useState("");
  const [formState, setFormState] = useState<FormState>("idle");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const handleSubmit = useCallback(
    async (e: React.FormEvent<HTMLFormElement>) => {
      e.preventDefault();
      if (formState === "sending" || formState === "sent") return;

      const trimmedEmail = email.trim();
      if (!trimmedEmail) {
        setErrorMessage("Please enter your email address.");
        setFormState("error");
        return;
      }

      setFormState("sending");
      setErrorMessage(null);

      try {
        const supabase = createSupabaseBrowserClient();
        const { error } = await supabase.auth.signInWithOtp({
          email: trimmedEmail,
          options: {
            // Redirect to the auth callback which exchanges the code for a session.
            // The route is app/(auth)/callback/route.ts; the (auth) route group is
            // stripped from the URL, so the real path is /callback (NOT /auth/callback).
            emailRedirectTo: `${window.location.origin}/callback`,
          },
        });

        if (error) {
          setErrorMessage(
            error.message === "Email rate limit exceeded"
              ? "Too many sign-in attempts. Please wait a moment and try again."
              : "Could not send the sign-in link. Please try again.",
          );
          setFormState("error");
          return;
        }

        setFormState("sent");
      } catch {
        setErrorMessage("Something went wrong. Please try again.");
        setFormState("error");
      }
    },
    [email, formState],
  );

  const handleRetry = useCallback(() => {
    setFormState("idle");
    setErrorMessage(null);
  }, []);

  // Sent confirmation state
  if (formState === "sent") {
    return (
      <div
        role="status"
        aria-live="polite"
        style={{
          display: "flex",
          flexDirection: "column",
          gap: "0.75rem",
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: "0.5rem",
            color: "var(--color-success)",
            fontFamily: "var(--font-body)",
            fontSize: "var(--text-body-sm)",
            fontWeight: 500,
          }}
        >
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <path
              d="M3 8L6.5 11.5L13 4.5"
              stroke="currentColor"
              strokeWidth="1.75"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
          Check your inbox
        </div>
        <p
          style={{
            fontFamily: "var(--font-body)",
            fontSize: "var(--text-body-sm)",
            color: "var(--color-ink-light)",
            lineHeight: 1.6,
            margin: 0,
          }}
        >
          We sent a sign-in link to{" "}
          <strong style={{ color: "var(--color-ink)", fontWeight: 500 }}>{email}</strong>.
          Click it to continue — the link expires in 60 minutes.
        </p>
        <button
          type="button"
          onClick={handleRetry}
          style={{
            alignSelf: "flex-start",
            background: "none",
            border: "none",
            padding: 0,
            fontFamily: "var(--font-body)",
            fontSize: "var(--text-body-xs)",
            color: "var(--color-ink-light)",
            cursor: "pointer",
            textDecoration: "underline",
            textUnderlineOffset: "2px",
          }}
        >
          Use a different email
        </button>
      </div>
    );
  }

  const isSending = formState === "sending";

  return (
    <form
      onSubmit={handleSubmit}
      noValidate
      style={{ display: "flex", flexDirection: "column", gap: "1rem" }}
    >
      <div>
        <label
          htmlFor="email-input"
          style={{
            display: "block",
            fontFamily: "var(--font-body)",
            fontSize: "var(--text-body-xs)",
            fontWeight: 600,
            color: "var(--color-ink-light)",
            textTransform: "uppercase",
            letterSpacing: "0.07em",
            marginBottom: "0.375rem",
          }}
        >
          Email address
        </label>
        <input
          id="email-input"
          type="email"
          name="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="you@example.com"
          disabled={isSending}
          aria-required="true"
          aria-describedby={errorMessage ? "email-error" : undefined}
          autoComplete="email"
          autoFocus
          style={{
            width: "100%",
            padding: "0.625rem 0.75rem",
            fontFamily: "var(--font-body)",
            fontSize: "var(--text-body-md)",
            color: "var(--color-ink)",
            backgroundColor: isSending ? "var(--color-paper-dark)" : "var(--color-paper)",
            border: `1px solid ${formState === "error" ? "var(--color-error-red)" : "var(--color-ink-faint)"}`,
            borderRadius: "var(--radius-md)",
            outline: "none",
            transition: "border-color 0.12s",
            opacity: isSending ? 0.7 : 1,
          }}
          onFocus={(e) => {
            if (formState !== "error")
              e.target.style.borderColor = "var(--color-amber)";
          }}
          onBlur={(e) => {
            if (formState !== "error")
              e.target.style.borderColor = "var(--color-ink-faint)";
          }}
        />
      </div>

      {/* Error message */}
      {errorMessage && (
        <div
          id="email-error"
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
          {errorMessage}
        </div>
      )}

      <button
        type="submit"
        disabled={isSending}
        aria-busy={isSending}
        style={{
          width: "100%",
          padding: "0.625rem 1rem",
          // Disabled: ink-faint bg + paper text (disabled states exempt from contrast AA).
          // Enabled: amber bg + ink text — contrast 5.5:1, passes AA.
          backgroundColor: isSending ? "var(--color-ink-faint)" : "var(--color-amber)",
          color: isSending ? "var(--color-paper)" : "var(--color-ink)",
          fontFamily: "var(--font-body)",
          fontSize: "var(--text-body-md)",
          fontWeight: 500,
          borderRadius: "var(--radius-md)",
          border: "none",
          cursor: isSending ? "not-allowed" : "pointer",
          transition: "background-color 0.12s",
          letterSpacing: "0.01em",
        }}
        onMouseEnter={(e) => {
          if (!isSending)
            // amber-light + ink text — contrast 7.75:1, passes AA.
            (e.currentTarget).style.backgroundColor = "var(--color-amber-light)";
        }}
        onMouseLeave={(e) => {
          if (!isSending)
            (e.currentTarget).style.backgroundColor = "var(--color-amber)";
        }}
      >
        {isSending ? "Sending link…" : "Send sign-in link"}
      </button>

      <p
        style={{
          fontFamily: "var(--font-body)",
          fontSize: "var(--text-body-xs)",
          color: "var(--color-ink-light)",
          textAlign: "center",
          lineHeight: 1.5,
          margin: 0,
        }}
      >
        We send a magic link — no password required.
        <br />
        New users are created automatically.
      </p>
    </form>
  );
}
