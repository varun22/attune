/**
 * components/LandingClient.tsx
 *
 * Public landing page client component.
 *
 * On mount, checks the Supabase session. If signed in, redirects to /dashboard.
 * If not signed in, renders the marketing content.
 *
 * Uses only createSupabaseBrowserClient (NEXT_PUBLIC_* env vars only — safe in
 * "use client" code). No secrets.
 */

"use client";

import { useEffect, useState } from "react";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";

type AuthState = "checking" | "authed" | "anon";

export function LandingClient() {
  const [authState, setAuthState] = useState<AuthState>("checking");

  useEffect(() => {
    let cancelled = false;
    const supabase = createSupabaseBrowserClient();
    supabase.auth.getSession().then(({ data }) => {
      if (cancelled) return;
      if (data.session) {
        setAuthState("authed");
        window.location.replace("/dashboard");
      } else {
        setAuthState("anon");
      }
    }).catch(() => {
      if (!cancelled) setAuthState("anon");
    });
    return () => { cancelled = true; };
  }, []);

  // While checking — show nothing (avoids flash of marketing content for authed users)
  if (authState === "checking" || authState === "authed") {
    return (
      <div style={{ minHeight: "100dvh", backgroundColor: "var(--color-paper)" }} aria-hidden="true" />
    );
  }

  return (
    <div
      style={{
        minHeight: "100dvh",
        backgroundColor: "var(--color-paper)",
        display: "flex",
        flexDirection: "column",
      }}
    >
      {/* Marketing nav */}
      <header
        style={{
          padding: "0 2.5rem",
          height: "3.5rem",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          borderBottom: "1px solid var(--color-paper-dark)",
          backgroundColor: "var(--color-paper)",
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
          Attune
        </span>
        <a
          href="/sign-in"
          style={{
            padding: "0.375rem 0.875rem",
            backgroundColor: "var(--color-amber)",
            color: "var(--color-ink)",
            fontFamily: "var(--font-body)",
            fontSize: "var(--text-body-sm)",
            fontWeight: 500,
            borderRadius: "var(--radius-md)",
            textDecoration: "none",
            transition: "background-color 0.12s",
          }}
        >
          Sign in
        </a>
      </header>

      {/* Hero — editorial, left-anchored, document-forward */}
      <main
        id="main-content"
        style={{
          flex: 1,
          display: "grid",
          gridTemplateColumns: "1fr 1fr",
          alignItems: "center",
          gap: 0,
        }}
      >
        {/* Left — copy */}
        <div
          style={{
            padding: "5rem 3.5rem 5rem 4rem",
            display: "flex",
            flexDirection: "column",
            gap: "1.5rem",
          }}
        >
          {/* Amber accent mark */}
          <div style={{ width: "2.5rem", height: "3px", backgroundColor: "var(--color-amber)" }} aria-hidden="true" />

          <h1
            style={{
              fontFamily: "var(--font-display)",
              fontSize: "var(--text-display-lg)",
              color: "var(--color-ink)",
              margin: 0,
              fontWeight: 400,
              lineHeight: 1.1,
              letterSpacing: "-0.03em",
            }}
          >
            Attune your resume
            <br />
            to every role
            <br />
            you apply to.
          </h1>

          <p
            style={{
              fontFamily: "var(--font-body)",
              fontSize: "var(--text-body-lg)",
              color: "var(--color-ink-light)",
              margin: 0,
              lineHeight: 1.6,
              maxWidth: "30rem",
            }}
          >
            Paste in your LaTeX resume and the job posting. We reword it to fit
            the role and hand back a polished PDF — the exact layout you
            designed, ready in under a minute.
          </p>

          {/* Feature bullets */}
          <ul
            style={{
              listStyle: "none",
              margin: 0,
              padding: 0,
              display: "flex",
              flexDirection: "column",
              gap: "0.5rem",
            }}
          >
            {[
              "Your formatting stays exactly as you designed it",
              "The role's keywords woven naturally into your experience",
              "Any hiccups fixed for you — you just get the PDF",
            ].map((text) => (
              <li
                key={text}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: "0.5rem",
                  fontFamily: "var(--font-body)",
                  fontSize: "var(--text-body-md)",
                  color: "var(--color-ink)",
                  lineHeight: 1.4,
                }}
              >
                <span
                  aria-hidden="true"
                  style={{
                    width: "0.375rem",
                    height: "0.375rem",
                    borderRadius: "50%",
                    backgroundColor: "var(--color-amber)",
                    flexShrink: 0,
                  }}
                />
                {text}
              </li>
            ))}
          </ul>

          <div style={{ marginTop: "0.5rem" }}>
            <a
              href="/sign-in"
              style={{
                display: "inline-block",
                padding: "0.75rem 2rem",
                backgroundColor: "var(--color-amber)",
                color: "var(--color-ink)",
                fontFamily: "var(--font-body)",
                fontSize: "var(--text-body-md)",
                fontWeight: 500,
                borderRadius: "var(--radius-md)",
                textDecoration: "none",
                letterSpacing: "0.01em",
                transition: "background-color 0.12s",
              }}
            >
              Get started — it&rsquo;s free
            </a>
          </div>
        </div>

        {/* Right — editorial document preview mockup */}
        <div
          aria-hidden="true"
          style={{
            padding: "3rem 3.5rem 3rem 2rem",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <div
            style={{
              width: "100%",
              maxWidth: "22rem",
              aspectRatio: "8.5 / 11",
              backgroundColor: "var(--color-paper)",
              border: "1px solid var(--color-ink-faint)",
              boxShadow: "var(--shadow-lift)",
              padding: "2rem",
              display: "flex",
              flexDirection: "column",
              gap: "0.75rem",
              position: "relative",
              overflow: "hidden",
            }}
          >
            {/* Amber accent at top */}
            <div style={{ width: "1.5rem", height: "3px", backgroundColor: "var(--color-amber)", marginBottom: "0.25rem" }} />
            {/* Fake name line */}
            <div style={{ height: "0.875rem", backgroundColor: "var(--color-ink)", borderRadius: "2px", width: "55%" }} />
            {/* Fake contact line */}
            <div style={{ height: "0.5rem", backgroundColor: "var(--color-paper-dark)", borderRadius: "2px", width: "70%" }} />
            {/* Divider */}
            <div style={{ height: "1px", backgroundColor: "var(--color-ink-faint)", margin: "0.25rem 0" }} />
            {/* Fake sections */}
            {[
              { label: 55, lines: [80, 90, 70, 85] },
              { label: 60, lines: [75, 95, 65, 80, 88] },
              { label: 50, lines: [70, 60] },
            ].map((section, si) => (
              <div key={si} style={{ display: "flex", flexDirection: "column", gap: "0.25rem" }}>
                <div style={{ height: "0.5rem", backgroundColor: "var(--color-ink)", borderRadius: "1px", width: `${section.label}%`, opacity: 0.7 }} />
                {section.lines.map((w, li) => (
                  <div key={li} style={{ height: "0.375rem", backgroundColor: "var(--color-paper-dark)", borderRadius: "1px", width: `${w}%` }} />
                ))}
              </div>
            ))}
          </div>
        </div>
      </main>

      {/* Footer — minimal */}
      <footer
        style={{
          borderTop: "1px solid var(--color-paper-dark)",
          padding: "1rem 2.5rem",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
        }}
      >
        <span
          style={{
            fontFamily: "var(--font-body)",
            fontSize: "var(--text-body-xs)",
            color: "var(--color-ink-light)",
          }}
        >
          Attune — private tool, no crawling.
        </span>
        <a
          href="/sign-in"
          style={{
            fontFamily: "var(--font-body)",
            fontSize: "var(--text-body-xs)",
            color: "var(--color-ink-light)",
          }}
        >
          Sign in
        </a>
      </footer>
    </div>
  );
}
