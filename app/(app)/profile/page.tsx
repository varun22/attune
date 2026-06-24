/**
 * app/(app)/profile/page.tsx — Account / profile settings.
 *
 * Surfaces:
 *   - Base resume library management (add, delete — freeing slots)
 *   - Sign-out
 *
 * Auth gating: middleware redirects unauthenticated users to /sign-in.
 * Nav shell: provided by app/(app)/layout.tsx.
 */

import type { Metadata } from "next";
import { ProfileClient } from "@/components/ProfileClient";

export const metadata: Metadata = {
  title: "Profile",
};

export default function ProfilePage() {
  return <ProfileClient />;
}
