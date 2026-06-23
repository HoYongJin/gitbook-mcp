// Flat config (ESLint 9+). TypeScript + Prettier-compatible.
import js from "@eslint/js";
import tseslint from "typescript-eslint";
import prettier from "eslint-config-prettier";

export default tseslint.config(
  // scripts/ holds standalone Node dev utilities (e.g. the live smoke test), not
  // part of the typed library/test surface — excluded from the strict lint rules.
  // src/tools/manifest.ts is generated (npm run generate:manifest); tsc still
  // typechecks it, but it is exempt from lint/format like other generated output.
  { ignores: ["dist/**", "node_modules/**", "coverage/**", "scripts/**", "src/tools/manifest.ts"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  prettier,
  {
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
      "@typescript-eslint/consistent-type-imports": "error",
      "no-console": ["error", { allow: ["error"] }],
    },
  },
  {
    // Tests may use console and looser typing.
    files: ["test/**/*.ts"],
    rules: { "no-console": "off" },
  },
);
