import { mkdtemp, mkdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "bun:test";

const script = resolve("scripts/build.ts");

it.each(["production", "dev"])("builds a named CommonJS plug-in and copies a %s install", async (mode) => {
  const directory = await mkdtemp(join(tmpdir(), "kagami-build-"));
  try {
    const destination = join(directory, "installed");
    await Promise.all([mkdir(join(directory, "src")), mkdir(destination)]);
    await Promise.all([
      Bun.write(join(directory, "manifest.json"), '{"version":"1.2.3"}'),
      Bun.write(join(directory, "package.json"), '{"version":"4.5.6"}'),
      Bun.write(join(directory, "styles.css"), ".probe {}"),
      Bun.write(
        join(directory, "src/main.ts"),
        `function NamedHelper() {}
export default class PluginProbe {
  names = [this.constructor.name, NamedHelper.name];
  versions = [MANIFEST_VERSION, PACKAGE_VERSION];
  host = global;
}`,
      ),
    ]);
    const result = Bun.spawnSync([process.execPath, script, mode], {
      cwd: directory,
      env: { ...process.env, BUILD_MODE: "", PATHS_TEST_INSTALL: destination },
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(result.exitCode).toBe(0);
    const bundle = await readFile(join(directory, "main.js"), "utf8");
    expect(bundle).toContain("module.exports");
    expect(bundle.includes("sourceMappingURL=data:")).toBe(mode === "dev");
    expect(await readFile(join(destination, "main.js"), "utf8")).toBe(bundle);
    expect(await readFile(join(destination, "styles.css"), "utf8")).toBe(".probe {}");
    const manifest = await Bun.file(join(destination, "manifest.json")).json();
    expect(manifest.version).toMatch(/^1\.2\.3\.\d+$/);
    const probe = Bun.spawnSync(
      [
        process.execPath,
        "-e",
        `globalThis.window = {}; const Plugin = require("./main.js").default;
console.log(JSON.stringify(new Plugin()));`,
      ],
      { cwd: directory, stdout: "pipe", stderr: "pipe" },
    );
    expect(probe.exitCode).toBe(0);
    expect(JSON.parse(probe.stdout.toString())).toEqual({
      names: ["PluginProbe", "NamedHelper"],
      versions: ["1.2.3", "4.5.6"],
      host: {},
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
