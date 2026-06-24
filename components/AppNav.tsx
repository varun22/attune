/**
 * components/AppNav.tsx
 *
 * Shared navigation shell for authenticated pages:
 *   Dashboard / Tailor / History / Profile
 *
 * Design: horizontal top bar matching the editorial identity — paper ground,
 * ink typography, amber active-state underline. No purple, no glassy cards.
 *
 * Keyboard: all nav links are focusable; aria-current="page" marks the active
 * route. The wordmark is a home-link for quick navigation.
 */

"use client";

import { usePathname } from "next/navigation";

interface NavLink {
  href: string;
  label: string;
}

const NAV_LINKS: NavLink[] = [
  { href: "/dashboard", label: "Dashboard" },
  { href: "/tailor",    label: "Tailor" },
  { href: "/history",   label: "History" },
  { href: "/profile",   label: "Profile" },
];

export function AppNav() {
  const pathname = usePathname();

  return (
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
      {/* Wordmark / home link */}
      <a
        href="/dashboard"
        style={{
          fontFamily: "var(--font-display)",
          fontSize: "var(--text-display-sm)",
          color: "var(--color-ink)",
          letterSpacing: "-0.01em",
          textDecoration: "none",
        }}
        aria-label="ResuTailor — go to dashboard"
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
          {NAV_LINKS.map(({ href, label }) => {
            const isActive = pathname === href || (href !== "/dashboard" && pathname.startsWith(href));
            return (
              <li key={href}>
                <a
                  href={href}
                  aria-current={isActive ? "page" : undefined}
                  style={{
                    fontFamily: "var(--font-body)",
                    fontSize: "var(--text-body-sm)",
                    fontWeight: isActive ? 500 : 400,
                    color: isActive ? "var(--color-ink)" : "var(--color-ink-light)",
                    textDecoration: "none",
                    paddingBottom: "0.125rem",
                    borderBottom: isActive ? "2px solid var(--color-amber)" : "2px solid transparent",
                    transition: "color 0.12s, border-color 0.12s",
                  }}
                >
                  {label}
                </a>
              </li>
            );
          })}
        </ul>
      </nav>
    </header>
  );
}
