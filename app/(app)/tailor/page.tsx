/**
 * app/(app)/tailor/page.tsx — Main tailoring screen.
 *
 * Layout intent (brief §10 — document-forward, PDF-hero):
 *   - Left panel:   resume LaTeX input + job description input + submit (TailorForm)
 *   - Center/main:  PDF preview hero — large, crisp
 *   - Right aside:  extracted keywords + download button
 *
 * This is a server component that renders the chrome (header + layout wrapper).
 * The interactive three-column shell is the TailorShell client component, which
 * manages state and drives the /api/tailor POST.
 *
 * Authentication: unauthenticated users are redirected to /sign-in by middleware.
 * The API route also enforces auth independently, returning 401 if called without
 * a valid session (which TailorForm surfaces as a readable error message).
 *
 * No secrets referenced here. No server-only imports.
 */

import type { Metadata } from "next";
import { TailorShell } from "@/components/TailorShell";

export const metadata: Metadata = {
  title: "Tailor Resume",
};

export default function TailorPage() {
  return (
    <>
      {/* Skip-to-main link for keyboard/screen-reader users — CSS-driven reveal */}
      <a href="#main-content" className="skip-to-main">
        Skip to main content
      </a>

      <div
        style={{
          minHeight: "100dvh",
          backgroundColor: "var(--color-paper)",
          display: "flex",
          flexDirection: "column",
        }}
      >
        {/* Top navigation bar */}
        <header
          style={{
            borderBottom: "1px solid var(--color-paper-dark)",
            backgroundColor: "var(--color-paper)",
            padding: "0 2rem",
            height: "3.25rem",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            flexShrink: 0,
          }}
        >
          {/* Wordmark */}
          <a
            href="/tailor"
            style={{
              fontFamily: "var(--font-display)",
              fontSize: "var(--text-display-sm)",
              color: "var(--color-ink)",
              letterSpacing: "-0.01em",
              textDecoration: "none",
            }}
            aria-label="ResuTailor — go to tailoring screen"
          >
            ResuTailor
          </a>

          <nav aria-label="Application navigation">
            <ul
              style={{
                listStyle: "none",
                margin: 0,
                padding: 0,
                display: "flex",
                gap: "1.5rem",
                alignItems: "center",
              }}
            >
              <li>
                <a
                  href="/tailor"
                  aria-current="page"
                  style={{
                    fontFamily: "var(--font-body)",
                    fontSize: "var(--text-body-sm)",
                    fontWeight: 500,
                    color: "var(--color-ink)",
                    textDecoration: "none",
                    paddingBottom: "0.125rem",
                    borderBottom: "2px solid var(--color-amber)",
                  }}
                >
                  Tailor
                </a>
              </li>
              <li>
                {/* History page is M10 — placeholder link retained for nav structure */}
                <a
                  href="#"
                  aria-disabled="true"
                  style={{
                    fontFamily: "var(--font-body)",
                    fontSize: "var(--text-body-sm)",
                    color: "var(--color-ink-faint)",
                    textDecoration: "none",
                    cursor: "default",
                  }}
                  tabIndex={-1}
                >
                  History
                </a>
              </li>
            </ul>
          </nav>
        </header>

        {/* Three-column interactive shell */}
        <TailorShell />
      </div>
    </>
  );
}
