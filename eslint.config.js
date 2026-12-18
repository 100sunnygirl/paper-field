// Lints the React frontend for hook mistakes that TypeScript cannot see.
// rules-of-hooks errors break React at runtime, so they fail CI; missing effect
// dependencies are warnings for now, because some are intentional (see the
// existing eslint-disable-next-line comments) and each needs a look by hand.
import reactHooks from "eslint-plugin-react-hooks";
import tseslint from "typescript-eslint";

export default [
  { ignores: ["dist/**", "src-tauri/**", "public/**", "node_modules/**", "test-results/**"] },
  {
    files: ["src/**/*.{ts,tsx}"],
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
    plugins: { "react-hooks": reactHooks },
    rules: {
      "react-hooks/rules-of-hooks": "error",
      "react-hooks/exhaustive-deps": "warn",
    },
  },
];
