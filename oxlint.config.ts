// Strict AI-ready Oxlint config: Ultracite core + anti-slop + @interfere/landmines + obsidianmd.
import obsidianmd from "eslint-plugin-obsidianmd";
import { defineConfig } from "oxlint";
import antiSlop from "ultracite/oxlint/anti-slop";
import core from "ultracite/oxlint/core";
import jsPlugins, { jsPluginSettings } from "ultracite/oxlint/js-plugins";

const unsupportedByBunLint = (rule: string) =>
  rule.startsWith("jsdoc/") || rule === "typescript/no-unsafe-class-instance-assignment";

// Type-aware obsidianmd rules run in eslint.config.mjs; AST obsidianmd rules run directly in bun lint.
const unsupportedObsidianRules = new Set([
  "obsidianmd/no-await-chainable",
  "obsidianmd/no-misused-promises",
  "obsidianmd/no-plugin-as-component",
  "obsidianmd/no-unsupported-api",
  "obsidianmd/no-view-references-in-plugin",
  "obsidianmd/prefer-create-el",
  "obsidianmd/prefer-file-manager-trash-file",
  "obsidianmd/prefer-instanceof",
  "obsidianmd/rule-custom-message",
  "obsidianmd/validate-license",
  "obsidianmd/validate-manifest",
]);

const obsidianRules = Object.fromEntries(
  obsidianmd.configs.recommended.flatMap((config) =>
    Object.entries(config.rules ?? {}).filter(
      ([rule]) => rule.startsWith("obsidianmd/") && !unsupportedObsidianRules.has(rule),
    ),
  ),
);

const nonReactJsPlugins = {
  ...jsPlugins,
  jsPlugins: jsPlugins.jsPlugins.filter(
    (plugin) => !(typeof plugin === "string" ? plugin : plugin.specifier).includes("react-doctor"),
  ),
  rules: Object.fromEntries(
    Object.entries(jsPlugins.rules ?? {}).filter(([rule]) => !rule.startsWith("react-doctor/")),
  ),
};

export default defineConfig({
  extends: [
    {
      ...core,
      plugins: core.plugins?.filter((plugin) => plugin !== "jsdoc"),
      rules: Object.fromEntries(Object.entries(core.rules ?? {}).filter(([rule]) => !unsupportedByBunLint(rule))),
    },
    nonReactJsPlugins,
    antiSlop,
  ],
  options: { typeAware: true },
  ignorePatterns: [
    ...(core.ignorePatterns ?? []),
    "main.js",
    "oxlint.config.ts",
    "eslint.config.mjs",
    "test/e2e-obsidian/**",
    ".amp/**",
  ],
  jsPlugins: [
    ...nonReactJsPlugins.jsPlugins,
    { name: "landmines-testing", specifier: "@interfere/landmines/testing" },
    { name: "landmines-style", specifier: "@interfere/landmines/style" },
    { name: "obsidianmd", specifier: "eslint-plugin-obsidianmd" },
  ],
  overrides: [
    {
      files: ["src/**/*.ts"],
      rules: {
        "eslint/no-restricted-imports": [
          "error",
          { patterns: [{ group: ["./*", "../*"], message: "Import from src with the @/ alias." }] },
        ],
      },
    },
    {
      files: ["src/main.ts", "src/ui/**/*.ts", "src/vault/**/*.ts"],
      rules: {
        ...obsidianRules,
      },
    },
    {
      files: ["src/**/*.unit.spec.ts", "src/**/*.integration.spec.ts", "test/**/*.unit.spec.ts"],
      rules: {
        "obsidianmd/no-nodejs-modules": "off",
        "obsidianmd/hardcoded-config-path": "off",
        "eslint/max-lines-per-function": "off",
        "eslint/max-lines": "off",
        "sonarjs/no-duplicate-string": "off",
        "sonarjs/no-hardcoded-passwords": "off",
      },
    },
  ],
  settings: jsPluginSettings,
  rules: {
    // ── AI-code simplicity & complexity ceilings ──────────────────────
    "eslint/complexity": ["error", 10],
    "sonarjs/cognitive-complexity": ["error", 12],
    "eslint/max-depth": ["error", 3],
    "eslint/max-lines-per-function": ["error", { max: 70, skipBlankLines: true, skipComments: true }],
    "eslint/max-lines": ["error", { max: 350, skipBlankLines: true, skipComments: true }],

    // ── Strict discriminated unions & type safety ─────────────────────
    "eslint/default-case": "off",
    "typescript/switch-exhaustiveness-check": ["error", { requireDefaultForNonUnion: true }],
    "typescript/consistent-return": "off",
    "sonarjs/no-inconsistent-returns": "off",
    "typescript/strict-boolean-expressions": "error",
    "typescript/no-explicit-any": "error",
    "typescript/no-unsafe-assignment": "error",
    "typescript/no-unsafe-call": "error",
    "typescript/no-unsafe-member-access": "error",
    "typescript/no-unsafe-return": "error",
    "typescript/no-unsafe-argument": "error",
    "typescript/no-unsafe-type-assertion": "error",
    "typescript/no-floating-promises": "error",
    "typescript/no-misused-promises": "error",
    "typescript/no-unnecessary-condition": "error",
    "typescript/no-extraneous-class": "error",

    // ── Anti-slop & Landmines (AI honesty rules) ──────────────────────
    "landmines-testing/no-fixed-sleep": "error",
    "landmines-testing/no-flake-masking": "error",
    "landmines-testing/no-test-doubles": "error",
    "landmines-testing/no-unsignaled-poll": "error",
    "landmines-style/no-comments": ["error", { allow: ["WARNING", "SAFETY"] }],

    // ── Minimal ergonomic overrides matching Obsidian & oxfmt idioms ──
    "import/no-namespace": "error",
    // Each module self-exports its namespace (`export * as Settings from "@/domain/settings"`), as in opencode.
    "import/no-self-import": "off",
    // A schema and its inferred type share one name (`Settings.Info` is both), as in starlight.
    "eslint/no-redeclare": "off",
    "unicorn/filename-case": ["error", { case: "kebabCase" }],
    "unicorn/catch-error-name": ["error", { ignore: ["^cause$"] }],
    "anti-slop/require-readable-spacing": "off",
    "eslint/func-style": "off",
    "eslint/curly": "off",
    "eslint/no-use-before-define": "off",
    "eslint/no-plusplus": "off",
    "eslint/no-await-in-loop": "off",
    "eslint/class-methods-use-this": "off",
    "eslint/no-new": "off",
    "sonarjs/constructor-for-side-effects": "off",
    "promise/avoid-new": "off",
    "eslint/no-void": "off",
    "eslint/max-classes-per-file": "off",
    "oxc/no-barrel-file": "off",
    "github/filenames-match-regex": "off",
    "sonarjs/function-name": "off",
    "sonarjs/shorthand-property-grouping": "off",
    "unicorn/prefer-dom-node-remove": "off",
    "typescript/parameter-properties": "off",
    "unicorn/switch-case-braces": "off",
    "eslint/prefer-destructuring": "off",
    "sonarjs/no-undefined-assignment": "off",
    "sonarjs/max-union-size": "off",
  },
});
