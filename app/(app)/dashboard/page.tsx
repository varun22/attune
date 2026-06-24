/**
 * app/(app)/dashboard/page.tsx — Behind-auth dashboard.
 *
 * Shows:
 *   - Base resume library (up to 5): add, delete, "Tailor from this base"
 *   - Recent tailorings: open/download PDF via signed URL
 *
 * Auth gating: middleware redirects unauthenticated users to /sign-in.
 * The shell nav is provided by app/(app)/layout.tsx.
 */

import type { Metadata } from "next";
import { DashboardClient } from "@/components/DashboardClient";

export const metadata: Metadata = {
  title: "Dashboard",
};

export default function DashboardPage() {
  return <DashboardClient />;
}
