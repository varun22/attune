/**
 * app/(app)/tailor/page.tsx — Main tailoring screen.
 *
 * Layout intent (brief §10 — document-forward, PDF-hero):
 *   - Left panel:   resume LaTeX input + job description input + submit (TailorForm)
 *   - Center/main:  PDF preview hero — large, crisp
 *   - Right aside:  extracted keywords + download button
 *
 * The AppNav shell and skip-to-main link are rendered by app/(app)/layout.tsx.
 *
 * Prefill from base resume: when the URL contains ?from=base, TailorShell
 * reads a base resume stored in sessionStorage under "rt_prefill_base"
 * (set by the dashboard "Tailor from this base" action). The latex itself
 * never appears in a URL — only an opaque signal param does.
 *
 * Authentication: unauthenticated users are redirected to /sign-in by middleware.
 * The API route also enforces auth independently.
 *
 * No secrets referenced here. No server-only imports.
 */

import type { Metadata } from "next";
import { TailorShell } from "@/components/TailorShell";

export const metadata: Metadata = {
  title: "Tailor Resume",
};

export default function TailorPage() {
  return <TailorShell />;
}
