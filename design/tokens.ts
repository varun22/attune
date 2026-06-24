/**
 * design/tokens.ts — Design token documentation and source of truth.
 *
 * These values are the canonical reference. The actual CSS custom properties
 * and Tailwind v4 theme tokens are declared in app/globals.css via the
 * @theme directive. Keep this file in sync with that block.
 *
 * IDENTITY:
 *   - Palette: Off-white paper ground (#F7F5F0), deep charcoal ink (#1A1A18),
 *     warm slate mid-tone (#6B6860), and a single confident amber accent (#C17B2F).
 *     No gradients, no purples/indigos, no glassy effects.
 *   - Type: "DM Serif Display" (characterful, editorial) paired with "Inter"
 *     (clean, legible body). The display font signals craft; Inter signals precision.
 *   - Spacing: 4px base unit, modest 8-step scale — intentional breathing room.
 *   - Feel: Editorial and document-forward. The PDF is the hero; UI arranges around it.
 */

// Palette
export const colors = {
  // Ground
  paper: "#F7F5F0",       // warm off-white base — not stark white, feels like paper
  paperDark: "#EDEAE2",   // slightly darker surface for sidebars, panels
  ink: "#1A1A18",         // near-black, warmer than #000 — body text, borders
  inkLight: "#6B6860",    // warm mid-slate — secondary text, labels, placeholders
  inkFaint: "#B8B5AE",    // very light — disabled states, subtle dividers

  // Accent — a single amber/ocre hue, confident and warm
  amber: "#C17B2F",       // primary interactive — CTA buttons, focus rings, keywords
  amberLight: "#E09B52",  // hover state of amber
  amberDim: "#8A5620",    // pressed / active state

  // Semantic
  errorRed: "#B03A2E",    // error text and borders
  errorBg: "#FDF1F0",     // error surface
  successGreen: "#2D6A4F",
  successBg: "#F0F7F4",
} as const;

// Type scale (rem, base 16px)
export const typeScale = {
  // Display — DM Serif Display, for major headings only
  displayLg: "2.5rem",   // 40px — hero / screen title
  displayMd: "1.875rem", // 30px — section header
  displaySm: "1.375rem", // 22px — card header, sidebar section

  // Body — Inter
  bodyLg: "1.0625rem",   // 17px — lead paragraph
  bodyMd: "0.9375rem",   // 15px — default body
  bodySm: "0.8125rem",   // 13px — captions, labels, meta
  bodyXs: "0.6875rem",   // 11px — fine print, timestamps
} as const;

// Spacing (multiples of 4px)
export const spacing = {
  "0": "0",
  "1": "0.25rem",  // 4px
  "2": "0.5rem",   // 8px
  "3": "0.75rem",  // 12px
  "4": "1rem",     // 16px
  "5": "1.25rem",  // 20px
  "6": "1.5rem",   // 24px
  "8": "2rem",     // 32px
  "10": "2.5rem",  // 40px
  "12": "3rem",    // 48px
  "16": "4rem",    // 64px
  "20": "5rem",    // 80px
  "24": "6rem",    // 96px
} as const;

// Border radius — restrained, not "glassy"
export const radius = {
  none: "0",
  sm: "0.125rem",  // 2px — subtle for inputs
  md: "0.25rem",   // 4px — buttons
  lg: "0.5rem",    // 8px — panels
} as const;
