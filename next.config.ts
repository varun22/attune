import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // react-pdf is `type: module` and pulls in pdfjs-dist 5.x — both ship modern,
  // untranspiled ESM. Without transpiling react-pdf, Next's client chunk throws a
  // module-init interop error at runtime ("Object.defineProperty called on
  // non-object"). Transpiling it makes the bundler process the ESM correctly.
  transpilePackages: ["react-pdf"],
  // pdfjs-dist is a heavy browser-only package; keep it external on the server.
  // (Renamed from experimental.serverComponentsExternalPackages in Next 15 —
  // under `experimental` it was silently ignored.)
  serverExternalPackages: ["pdfjs-dist"],
  webpack: (config, { isServer, nextRuntime }) => {
    // pdfjs-dist ships build/pdf.mjs as a PRE-BUNDLED webpack output (note the
    // internal `/******/` runtime). Treating node_modules .mjs as
    // `javascript/auto` makes webpack wrap it the way the inner bundle expects.
    config.module.rules.push({
      test: /\.mjs$/,
      include: /node_modules/,
      type: "javascript/auto",
      resolve: { fullySpecified: false },
    });

    // ROOT CAUSE of the "Object.defineProperty called on non-object" crash:
    // in the production client build, webpack's module concatenation (scope
    // hoisting) merges pdfjs's pre-bundled module into the surrounding scope and
    // mangles its inner runtime `exports`, so `Object.defineProperty(exports, …)`
    // receives a non-object and throws at module-init in the browser.
    //
    // Disable concatenation ONLY for the browser client bundle (nextRuntime is
    // undefined there; the edge/node server passes keep it). CRITICAL: assign a
    // FRESH optimization object rather than mutating config.optimization in
    // place — Next shares that object reference across the client/server/edge
    // webpack passes, so an in-place mutation leaks into the edge middleware
    // bundle and makes it throw "Code generation from strings disallowed".
    if (!isServer && nextRuntime === undefined) {
      config.optimization = { ...config.optimization, concatenateModules: false };
    }

    return config;
  },
};

export default nextConfig;
