/**
 * app/page.tsx — Public landing page.
 *
 * Unauthenticated marketing entry. Presents the product and routes visitors to
 * /sign-in (or /dashboard if already signed in — that redirect is handled
 * client-side via LandingRedirect, which checks the Supabase session without
 * any server-side import of secrets).
 *
 * This route is public (middleware excludes "/" from auth gating).
 * No secrets, no server-only imports.
 */

import type { Metadata } from "next";
import { LandingClient } from "@/components/LandingClient";

export const metadata: Metadata = {
  title: "Attune — attune your resume to every role",
  description:
    "Paste in your LaTeX resume and the job posting. Attune rewords it to fit the role and hands back a polished PDF — the exact layout you designed, in under a minute.",
};

export default function LandingPage() {
  return <LandingClient />;
}
