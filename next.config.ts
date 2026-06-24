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
  webpack: (config) => {
    // pdfjs-dist ships build/pdf.mjs as a PRE-BUNDLED webpack output (note the
    // internal `/******/` runtime). When Next's webpack re-processes it as a
    // strict, fully-specified ESM module, scope-hoisting mangles the inner
    // runtime's `exports`, so its `Object.defineProperty(exports, ...)` helper
    // receives a non-object and throws "Object.defineProperty called on
    // non-object" at module-init time in the browser. Treating node_modules
    // .mjs as `javascript/auto` makes webpack wrap it the way the inner bundle
    // expects, resolving the interop.
    config.module.rules.push({
      test: /\.mjs$/,
      include: /node_modules/,
      type: "javascript/auto",
      resolve: { fullySpecified: false },
    });
    return config;
  },
};

export default nextConfig;
