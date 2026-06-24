import { dirname } from "path";
import { fileURLToPath } from "url";
import { FlatCompat } from "@eslint/eslintrc";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const compat = new FlatCompat({
  baseDirectory: __dirname,
});

// eslint-config-next (via "next/core-web-vitals") already pulls in:
//   - @typescript-eslint/eslint-plugin (with no-explicit-any as warn)
//   - eslint-plugin-jsx-a11y
//   - eslint-plugin-react / react-hooks
// We extend it and do not re-declare the plugin in a separate config block
// because flat config requires plugins to be registered in the same object
// where their rules are referenced. The compat layer handles that wiring.
const eslintConfig = [
  ...compat.extends("next/core-web-vitals"),
];

export default eslintConfig;
