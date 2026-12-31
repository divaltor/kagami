import { exit } from "node:process";
import { z } from "zod";

const MANIFEST_PATH = "manifest.json";
const PACKAGE_PATH = "package.json";
const VERSIONS_PATH = "versions.json";
const STYLES_PATH = "styles.css";

interface CheckIssue {
  file: string;
  line?: number;
  message: string;
}

const CSS_RULES: readonly { pattern: RegExp; message: string }[] = [
  {
    pattern: /:has\(/u,
    message: "Avoid :has() — Obsidian scanner warns on broad selector invalidation.",
  },
  {
    pattern: /!important\b/iu,
    message: "Avoid !important — increase selector specificity or use CSS variables instead.",
  },
  {
    pattern: /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?)\((?!\s*var\()/iu,
    message: "Avoid hardcoded colors — use Obsidian CSS variables instead.",
  },
];

function stripCssComments(source: string): string {
  return source.replaceAll(/\/\*[\s\S]*?\*\//gu, (match) => match.replaceAll(/[^\n]/gu, " "));
}

const manifestKeys = ["id", "name", "version", "minAppVersion", "description", "author"] as const;
const optionalString = z.string().optional().catch(undefined);
const manifestSchema = z.object({
  id: optionalString,
  name: optionalString,
  version: optionalString,
  minAppVersion: optionalString,
  description: optionalString,
  author: optionalString,
});
const packageSchema = z.object({ version: optionalString });
const versionsSchema = z.record(z.string(), z.string());

async function readJson<T>(path: string, schema: z.ZodType<T>, fallback: T, issues: CheckIssue[]): Promise<T> {
  try {
    return schema.parse(JSON.parse(await Bun.file(path).text()));
  } catch (error) {
    issues.push({ file: path, message: error instanceof Error ? error.message : "Could not read JSON." });
    return fallback;
  }
}

async function checkStyles(issues: CheckIssue[]): Promise<void> {
  const file = Bun.file(STYLES_PATH);
  if (!(await file.exists())) return;
  const lines = stripCssComments(await file.text()).split(/\r?\n/u);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line === undefined) continue;
    for (const rule of CSS_RULES) {
      if (rule.pattern.test(line)) {
        issues.push({ file: STYLES_PATH, line: i + 1, message: rule.message });
      }
    }
  }
}

function checkManifestDescription(description: string | undefined, issues: CheckIssue[]): void {
  const desc = description?.trim();
  if (desc === undefined) return;
  if (desc.length > 250) {
    issues.push({ file: MANIFEST_PATH, message: `Description is ${desc.length} chars (max 250).` });
  }
  if (!desc.endsWith(".")) {
    issues.push({ file: MANIFEST_PATH, message: "Description should end with a period." });
  }
  if (/^this\s+(?:is\s+a\s+)?plugin\b/iu.test(desc)) {
    issues.push({
      file: MANIFEST_PATH,
      message: 'Avoid starting description with "This plugin / This is a plugin".',
    });
  }
}

function checkManifestVersions(
  manifest: z.infer<typeof manifestSchema>,
  pkg: z.infer<typeof packageSchema>,
  versions: Record<string, string>,
  issues: CheckIssue[],
): void {
  const { version: manifestVersion, minAppVersion } = manifest;
  if (manifestVersion !== undefined && pkg.version !== undefined && manifestVersion !== pkg.version) {
    issues.push({
      file: MANIFEST_PATH,
      message: `Version mismatch: ${MANIFEST_PATH} (${manifestVersion}) !== ${PACKAGE_PATH} (${pkg.version}).`,
    });
  }
  if (manifestVersion !== undefined && minAppVersion !== undefined && versions[manifestVersion] !== minAppVersion) {
    issues.push({
      file: VERSIONS_PATH,
      message: `Expected ${VERSIONS_PATH}["${manifestVersion}"] === "${minAppVersion}".`,
    });
  }
}

async function checkManifestAndLicense(issues: CheckIssue[]): Promise<void> {
  if (!(await Bun.file("LICENSE").exists())) {
    issues.push({ file: "LICENSE", message: "Missing LICENSE file required for Obsidian plugins." });
  }
  const manifest = await readJson(MANIFEST_PATH, manifestSchema, {}, issues);
  const pkg = await readJson(PACKAGE_PATH, packageSchema, {}, issues);
  const versions = await readJson(VERSIONS_PATH, versionsSchema, {}, issues);
  for (const key of manifestKeys) {
    const val = manifest[key];
    if (val === undefined || val.trim().length === 0) {
      issues.push({ file: MANIFEST_PATH, message: `Field "${key}" must be a non-empty string.` });
    }
  }
  checkManifestDescription(manifest.description, issues);
  checkManifestVersions(manifest, pkg, versions, issues);
}

async function main(): Promise<void> {
  const issues: CheckIssue[] = [];
  await checkStyles(issues);
  await checkManifestAndLicense(issues);
  if (issues.length > 0) {
    for (const issue of issues) {
      const loc = issue.line === undefined ? issue.file : `${issue.file}:${issue.line}`;
      console.error(`obsidian-check: ${loc}: ${issue.message}`);
    }
    exit(1);
  }
  console.info("obsidian-check: styles.css, manifest.json, versions.json, and LICENSE passed");
}

await main();
