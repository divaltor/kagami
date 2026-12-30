import { copyFile, stat, watch } from "node:fs/promises";
import path from "node:path";

const production = process.argv.includes("production") || process.env.BUILD_MODE === "production";
const watching = process.argv.includes("--watch");

const installPaths = (process.env.PATHS_TEST_INSTALL ?? "")
  .split(path.delimiter)
  .map((directory) => directory.trim())
  .filter(Boolean);

async function readVersionedJson(filename: string) {
  const value: unknown = await Bun.file(filename).json();

  if (typeof value !== "object" || value === null || !("version" in value) || typeof value.version !== "string") {
    throw new Error(`${filename} must contain a version string`);
  }

  return { ...value, version: value.version };
}

async function build() {
  const manifest = await readVersionedJson("manifest.json");
  const pkg = await readVersionedJson("package.json");

  const result = await Bun.build({
    entrypoints: ["src/main.ts"],
    outdir: ".",
    naming: "main.js",
    target: "browser",
    format: "cjs",
    external: ["obsidian", "electron", "crypto", "@codemirror/*", "@lezer/*"],
    define: {
      MANIFEST_VERSION: JSON.stringify(manifest.version),
      PACKAGE_VERSION: JSON.stringify(pkg.version),
      global: "window",
    },
    banner: "/* Generated bundle. See the kagami repository for source. */",
    sourcemap: production ? "none" : "inline",
    // Service lookup and diagnostics depend on constructor and function names.
    minify: production ? { whitespace: true, syntax: true, identifiers: true, keepNames: true } : false,
  });

  if (!result.success) throw new AggregateError(result.logs, "Build failed");

  for (const installPath of installPaths) {
    const destination = path.resolve(installPath);
    const info = await stat(destination, { throwIfNoEntry: false });

    if (info === undefined || !info.isDirectory()) {
      console.warn(`Test install path ${destination} does not exist`);
      continue;
    }

    await Promise.all([
      Bun.write(
        `${destination}/manifest.json`,
        JSON.stringify({ ...manifest, version: `${manifest.version}.${Date.now()}` }, null, 2),
      ),
      copyFile("main.js", `${destination}/main.js`),
      copyFile("styles.css", `${destination}/styles.css`),
    ]);
  }

  console.log(`Built main.js (${result.outputs[0].size.toLocaleString("en-GB")} bytes)`);
}

async function rebuild() {
  try {
    await build();
  } catch (error) {
    if (!watching) throw error;
    console.error(error);
  }
}

await rebuild();

if (watching) {
  for await (const _event of watch("src", { recursive: true })) {
    await rebuild();
  }
}
