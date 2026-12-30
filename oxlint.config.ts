// Ultracite + Starlight oxlint rules adapted from ~/dev/timeburn for Self-hosted LiveSync (CouchDB Obsidian plugin).
import obsidianmd from "eslint-plugin-obsidianmd";
import { defineConfig } from "oxlint";
import antiSlop from "ultracite/oxlint/anti-slop";
import core from "ultracite/oxlint/core";
import jsPlugins, { jsPluginSettings } from "ultracite/oxlint/js-plugins";

// `bun lint` implements neither the jsdoc plugin nor this type-aware rule, and exits 2 on unsupported rules.
const unsupportedByBunLint = (rule: string) =>
  rule.startsWith("jsdoc/") || rule === "typescript/no-unsafe-class-instance-assignment";

// `bun lint` does not pass TypeScript `parserServices.program` to JS plugins, and manifest/license JSON rules
// require ESLint's JSON parser; all other 31 obsidianmd AST rules run directly inside `bun lint`.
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
    "main_org.js",
    "meta-*.json",
    "meta.json",
    "oxlint.config.ts",
    "eslint.config.mjs",
    "esbuild.config.mjs",
    "terser.config.mjs",
    "version-bump.mjs",
    "vitest.config.*.ts",
    "test/**",
    "utils/**",
    "_tools/**",
  ],
  jsPlugins: [
    ...nonReactJsPlugins.jsPlugins,
    { name: "landmines-testing", specifier: "@interfere/landmines/testing" },
    { name: "obsidianmd", specifier: "eslint-plugin-obsidianmd" },
  ],
  overrides: [
    {
      files: ["src/**/*.ts"],
      rules: obsidianRules,
    },
    {
      files: ["src/**/*.unit.spec.ts", "src/**/*.integration.spec.ts"],
      rules: {
        "landmines-testing/no-test-doubles": "off",
        "landmines-testing/no-flake-masking": "off",
      },
    },
  ],
  settings: jsPluginSettings,
  rules: {
    "eslint/func-style": "off",
    "oxc/no-barrel-file": "off",
    "eslint/curly": "off",
    "eslint/no-use-before-define": "off",
    "sonarjs/function-name": "off",
    "github/array-foreach": "off",
    "github/no-then": "off",
    "promise/prefer-await-to-then": "off",
    "promise/prefer-await-to-callbacks": "off",
    "unicorn/catch-error-name": ["error", { ignore: ["^cause$"] }],
    "typescript/no-non-null-assertion": "off",
    "eslint/no-plusplus": "off",
    "eslint/no-await-in-loop": "off",
    "sonarjs/array-constructor": "off",
    "node/callback-return": "off",
    "sonarjs/no-wildcard-import": "off",
    "anti-slop/require-safety-comment-for-type-assertion": "off",
    "anti-slop/no-known-value-widening": "off",
    "anti-slop/no-runtime-typeof": "off",
    "eslint/max-classes-per-file": "off",
    "typescript/no-namespace": "off",
    "eslint/no-inner-declarations": "off",
    "eslint/func-names": "off",
    "eslint/no-redeclare": "off",
    "sonarjs/no-built-in-override": "off",
    "typescript/no-extraneous-class": "off",
    "unicorn/no-static-only-class": "off",
    "eslint/no-eq-null": "off",
    "eslint/eqeqeq": ["error", "always", { null: "ignore" }],
    "sonarjs/pseudo-random": "off",
    "sonarjs/todo-tag": "off",
    "sonarjs/shorthand-property-grouping": "off",
    "eslint/no-warning-comments": "off",
    "import/no-namespace": "error",
    // Obsidian API idioms: ItemView overrides return literals, `new Notice`/`new Setting` act via construction,
    // `void promise` marks intentional fire-and-forget in DOM callbacks, and `Component#removeChild` is not DOM.
    "eslint/class-methods-use-this": "off",
    "eslint/no-new": "off",
    "eslint/no-void": "off",
    "unicorn/prefer-dom-node-remove": "off",
    // tsconfig.json targets ES2018 lib (no ES2021 String.prototype.replaceAll).
    "unicorn/prefer-string-replace-all": "off",
  },
});
