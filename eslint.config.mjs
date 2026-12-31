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
      "no-restricted-syntax": [
        "error",
        {
          selector: "TryStatement NewExpression[callee.name='URL']",
          message: "Validate URLs with Zod (z.url) instead of try/catch around new URL().",
        },
        {
          selector: "TryStatement CallExpression[callee.object.name='URL'][callee.property.name='parse']",
          message: "Validate URLs with Zod (z.url) instead of try/catch around URL.parse().",
        },
        {
          selector: "TryStatement CallExpression[callee.name=/^decodeURI(?:Component)?$/]",
          message: "Avoid try/catch around decodeURI(Component); use URLSearchParams or a Zod codec.",
        },
        {
          selector: "BinaryExpression[left.type='MemberExpression'][left.property.name='protocol']",
          message: "Validate URL protocols with z.url({ protocol: ... }) instead of manual .protocol checks.",
        },
        {
          selector: "BinaryExpression[right.type='MemberExpression'][right.property.name='protocol']",
          message: "Validate URL protocols with z.url({ protocol: ... }) instead of manual .protocol checks.",
        },
      ],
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
