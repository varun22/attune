/**
 * lib/tailor/route-overrides.ts — Dependency-injection seam for the tailor route.
 *
 * This module owns:
 *   - The `RouteOverrides` type (injectable dependencies).
 *   - The singleton override store that the route reads at runtime.
 *   - `setTestOverrides` / `clearTestOverrides` / `getTestOverrides` so that
 *     test files can import these helpers from a normal lib module instead of
 *     from the Next.js route file (Next.js 15 rejects non-HTTP named exports
 *     from route files).
 *
 * ## Production behaviour
 *
 * The override store is `null` by default and is only populated by tests.
 * Nothing in the production call-path sets it, so the route always uses its
 * real env-driven provider and compile config in production.
 *
 * ## Test usage
 *
 * ```ts
 * import { setTestOverrides, clearTestOverrides } from "@/lib/tailor/route-overrides";
 *
 * // Static compile config (M5 tests):
 * beforeEach(() => setTestOverrides({ provider: new MockTailorProvider(), compileConfig: ... }));
 *
 * // Stateful compile function (M6 repair loop tests):
 * let callCount = 0;
 * beforeEach(() => setTestOverrides({
 *   provider: new MockTailorProvider({ repairSucceedsOnAttempt: 1 }),
 *   compileFn: async (tex) => {
 *     callCount++;
 *     if (callCount === 1) return { ok: false, error: "...", log: "..." };
 *     return { ok: true, pdfBytes: FAKE_PDF };
 *   },
 * }));
 * afterEach(() => { clearTestOverrides(); callCount = 0; });
 * ```
 *
 * ## compileConfig vs compileFn
 *
 * `compileConfig` (existing) injects a static URL+token and relies on a global
 * `fetch` mock to control what the compile service returns. It is the right tool
 * for tests that don't care about per-call state (M5-era tests).
 *
 * `compileFn` (M6) replaces the entire `compile(tex, config?)` call with a
 * stateful function that the test controls directly. The route prefers `compileFn`
 * over `compileConfig` when both are present. This lets the repair-loop tests
 * simulate "first call fails, second succeeds" without needing a stateful fetch mock.
 *
 * @module lib/tailor/route-overrides
 */

import type { TailorProvider, CompileResult } from "@/lib/types";
import type { CompileClientConfig } from "@/lib/compile/client";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/**
 * CompileFn — a stateful compile function for test injection (M6).
 *
 * Receives the full LaTeX source and returns a CompileResult promise.
 * THROWS on infrastructure errors (same contract as the real compile()).
 * Does NOT receive a config — it owns its own state.
 */
export type CompileFn = (tex: string) => Promise<CompileResult>;

/**
 * RouteOverrides — injectable dependencies for the tailor route.
 *
 * `provider`      — TailorProvider to use instead of the env-selected one.
 * `compileConfig` — CompileClientConfig to inject into compile() so tests
 *                   never need real env vars or a network compile service.
 * `compileFn`     — Stateful compile function (M6). When present, the route
 *                   calls `compileFn(tex)` instead of `compile(tex, config)`.
 *                   Takes precedence over `compileConfig` when both are set.
 */
export interface RouteOverrides {
  provider?: TailorProvider;
  compileConfig?: CompileClientConfig;
  compileFn?: CompileFn;
}

// ---------------------------------------------------------------------------
// Singleton override store
// ---------------------------------------------------------------------------

/**
 * Module-level override store — null in production, set by tests.
 * Using module-level state (not a global) is safe in Next.js server-side
 * handler tests because Vitest runs each test file in its own module scope.
 */
let _overrides: RouteOverrides | null = null;

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * getTestOverrides — return the current override store (null in production).
 *
 * Called by the route to read the injected provider and/or compileConfig.
 */
export function getTestOverrides(): RouteOverrides | null {
  return _overrides;
}

/**
 * setTestOverrides — install dependency overrides for the current test.
 * Must be paired with clearTestOverrides() in afterEach.
 */
export function setTestOverrides(overrides: RouteOverrides): void {
  _overrides = overrides;
}

/**
 * clearTestOverrides — remove all overrides; restores production defaults.
 */
export function clearTestOverrides(): void {
  _overrides = null;
}
