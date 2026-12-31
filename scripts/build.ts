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

function createInlineWorkerPlugin() {
  return {
    name: "commonlib-inline-worker",
    setup(buildContext: Bun.PluginBuilder) {
      buildContext.onResolve({ filter: /bg\.worker\.ts\?worker&inline$/ }, (args) => ({
        namespace: "commonlib-inline-worker",
        path: path.resolve(path.dirname(args.importer), "bg.worker.ts"),
      }));
      buildContext.onLoad({ filter: /.*/, namespace: "commonlib-inline-worker" }, async (args) => {
        const workerBuild = await Bun.build({
          entrypoints: [args.path],
          target: "browser",
          format: "iife",
          external: ["crypto"],
          define: {
            global: "self",
          },
          minify: production ? { whitespace: true, syntax: true, identifiers: true, keepNames: true } : false,
        });

        if (!workerBuild.success) throw new AggregateError(workerBuild.logs, "Inline worker build failed");

        const workerSource = await workerBuild.outputs[0].text();
        return {
          contents: `const workerSource = ${JSON.stringify(workerSource)};
export default function createWorker() {
  const blob = new Blob([workerSource], { type: "text/javascript" });
  const url = URL.createObjectURL(blob);
  try {
    return new Worker(url);
  } finally {
    URL.revokeObjectURL(url);
  }
}`,
          loader: "js" as const,
        };
      });
    },
  };
}

async function build() {
  const manifest = await readVersionedJson("manifest.json");
  const pkg = await readVersionedJson("package.json");
  const inlineWorkerPlugin = createInlineWorkerPlugin();

  const result = await Bun.build({
    entrypoints: ["src/main.ts"],
    outdir: ".",
    naming: "main.js",
    target: "browser",
    format: "cjs",
    external: ["obsidian", "electron", "crypto", "@codemirror/*", "@lezer/*"],
    plugins: [inlineWorkerPlugin],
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
