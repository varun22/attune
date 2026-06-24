/**
 * tests/setup.ts — Vitest global setup.
 *
 * Imported by vitest.config.ts as `setupFiles`.
 * Adds @testing-library/jest-dom matchers so `expect(el).toBeInTheDocument()`
 * works in jsdom component tests without per-file imports.
 */

import "@testing-library/jest-dom";
