import obsidianmd from "eslint-plugin-obsidianmd";

const tsParser = obsidianmd.configs.recommended.find((config) => config.languageOptions?.parser)?.languageOptions
  ?.parser;

if (tsParser === undefined) {
  throw new Error("Could not resolve TypeScript parser from eslint-plugin-obsidianmd.");
}

export default [
  {
    files: ["src/**/*.ts"],
    ignores: ["src/**/*.unit.spec.ts", "src/**/*.integration.spec.ts", "src/**/*.d.ts"],
    languageOptions: {
      parser: tsParser,
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    plugins: {
      obsidianmd,
    },
    rules: {
      "obsidianmd/no-await-chainable": "error",
      "obsidianmd/no-misused-promises": "error",
      "obsidianmd/no-plugin-as-component": "error",
      "obsidianmd/no-unsupported-api": "error",
      "obsidianmd/no-view-references-in-plugin": "error",
      "obsidianmd/prefer-create-el": "warn",
      "obsidianmd/prefer-file-manager-trash-file": "warn",
      "obsidianmd/prefer-instanceof": "off",
    },
  },
];
