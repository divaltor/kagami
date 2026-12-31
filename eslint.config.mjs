import obsidianmd from "eslint-plugin-obsidianmd";

export default [
  ...obsidianmd.configs.recommended,
  {
    files: ["src/**/*.ts"],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      "obsidianmd/prefer-instanceof": "off",
    },
  },
  {
    files: ["manifest.json"],
    rules: {
      "obsidianmd/validate-manifest": ["error", { checkId: true }],
    },
  },
  {
    ignores: [
      "main.js",
      "node_modules/**",
      "scripts/**",
      "test/**",
      "src/**/*.unit.spec.ts",
      "src/**/*.integration.spec.ts",
      "src/**/*.d.ts",
      "oxlint.config.ts",
      "eslint.config.mjs",
    ],
  },
];
