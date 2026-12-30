import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "bun:test";

it.each([
  ["class Probe { static { this.value = 1; } }; /(?<=x)y/d;", true],
  ["/[a&&b]/v;", false],
  ['new RegExp("[a&&b]", "v");', false],
  ['RegExp("[a&&b]", "v");', false],
  ["using resource = open();", false],
])("checks the iOS 16.4 syntax baseline: %s", async (source, compatible) => {
  const directory = await mkdtemp(join(tmpdir(), "kagami-compatibility-"));
  try {
    const file = join(directory, "bundle.js");
    await Bun.write(file, source);
    const result = Bun.spawnSync(
      [process.execPath, resolve("scripts/check-compatibility.ts"), "--file", file, "--ios", "16.4"],
      { stdout: "pipe", stderr: "pipe" },
    );
    expect(result.exitCode === 0).toBe(compatible);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
