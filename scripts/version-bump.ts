import manifest from "../manifest.json";
import pkg from "../package.json";
import previousVersions from "../versions.json";

const versions: Record<string, string> = previousVersions;

manifest.version = pkg.version;

versions[pkg.version] ??= manifest.minAppVersion;

await Bun.write("manifest.json", `${JSON.stringify(manifest, null, 2)}\n`);

await Bun.write("versions.json", `${JSON.stringify(versions, null, 2)}\n`);
