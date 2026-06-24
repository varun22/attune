/**
 * app/(app)/layout.tsx — shared layout for all behind-auth pages.
 *
 * Renders the AppNav shell above every (app) route. Auth gating is
 * handled by middleware; this layout just provides the chrome.
 *
 * No secrets, no server-only imports. AppNav is a client component that
 * reads `usePathname()` for active-state highlighting.
 */

import { AppNav } from "@/components/AppNav";

// Skip-to-main is a CSS-class-only link — no event handlers, safe in a
// server layout component.
export default function AppLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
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
        <AppNav />
        {children}
      </div>
    </>
  );
}
