/**
 * app/(app)/history/page.tsx — Full tailoring history list.
 *
 * Lists all of the user's past tailorings via GET /api/history.
 * Each item can open its PDF via GET /api/tailorings/[id]/pdf (signed URL).
 * No resume/JD content in any URL.
 *
 * Auth gating: middleware redirects unauthenticated users to /sign-in.
 * Nav shell: provided by app/(app)/layout.tsx.
 */

import type { Metadata } from "next";
import { HistoryClient } from "@/components/HistoryClient";

export const metadata: Metadata = {
  title: "History",
};

export default function HistoryPage() {
  return <HistoryClient />;
}
