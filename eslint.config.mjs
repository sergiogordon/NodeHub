import js from "@eslint/js";
import globals from "globals";
import tseslint from "typescript-eslint";

export default [
  { ignores: ["dist/**", ".next/**", "node_modules/**", "next-env.d.ts"] },
  {
    files: ["server/**/*.mjs"],
    languageOptions: { globals: globals.node },
    rules: {
      ...js.configs.recommended.rules,
      "no-unused-vars": "off",
      // These expressions reject hostile control characters; redacted errors
      // intentionally omit upstream causes containing account information.
      "no-control-regex": "off",
      "preserve-caught-error": "off",
    },
  },
  { files: ["server/**/*.test.mjs"], rules: { "no-useless-escape": "off" } },
  {
    // OCR CI helpers: they handle the DeepSeek key and the webhook/dispatch
    // tokens, so they get the same recommended-rule baseline as the server.
    files: ["scripts/**/*.mjs"],
    languageOptions: { globals: { ...globals.node, fetch: "readonly" } },
    rules: {
      ...js.configs.recommended.rules,
      "no-unused-vars": "off",
      "preserve-caught-error": "off",
    },
  },
  {
    files: ["src/**/*.{ts,tsx}", "app/**/*.{ts,tsx}", "workflows/**/*.ts", "proxy.ts", "next.config.ts"],
    languageOptions: { parser: tseslint.parser, globals: globals.browser, parserOptions: { ecmaFeatures: { jsx: true } } },
    // TypeScript's strict compiler handles names and types. These rules catch
    // control-flow and syntax mistakes without duplicating compiler diagnostics.
    rules: { "no-debugger": "error", "no-duplicate-case": "error", "no-unreachable": "error", "no-unsafe-finally": "error", "no-constant-binary-expression": "error" },
  },
];
