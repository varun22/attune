/**
 * app/layout.tsx — Root layout for ResuTailor.
 *
 * Sets up the HTML shell, loads the design-system fonts via next/font,
 * imports globals.css (the Tailwind v4 @theme entry point), and declares
 * base metadata. All route groups ((app)/ and (auth)/) nest inside this.
 *
 * No secrets referenced here — only public metadata and font configuration.
 */

import type { Metadata } from "next";
import { DM_Serif_Display, Inter } from "next/font/google";
import "./globals.css";

// ---------------------------------------------------------------------------
// Font loading via next/font (replaces the Google Fonts @import in globals.css
// for production — next/font handles self-hosting and eliminates layout shift).
// The CSS variable names mirror the @theme font-family tokens in globals.css.
// ---------------------------------------------------------------------------

const dmSerifDisplay = DM_Serif_Display({
  weight: ["400"],
  style: ["normal", "italic"],
  subsets: ["latin"],
  variable: "--font-display",
  display: "swap",
});

const inter = Inter({
  weight: ["400", "500", "600"],
  subsets: ["latin"],
  variable: "--font-body",
  display: "swap",
});

// ---------------------------------------------------------------------------
// Metadata
// ---------------------------------------------------------------------------

export const metadata: Metadata = {
  title: {
    default: "ResuTailor",
    template: "%s | ResuTailor",
  },
  description:
    "Re-tailor your resume to any job description in seconds — LaTeX formatting preserved.",
  robots: {
    index: false, // private tool; no public crawling
    follow: false,
  },
};

// ---------------------------------------------------------------------------
// Root layout
// ---------------------------------------------------------------------------

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      className={`${dmSerifDisplay.variable} ${inter.variable}`}
      suppressHydrationWarning
    >
      <body>
        {children}
      </body>
    </html>
  );
}
