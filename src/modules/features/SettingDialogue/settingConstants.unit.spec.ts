import { describe, expect, it } from "bun:test";
import { getConfig, getConfName } from "./settingConstants";

describe("setting manifest labels", () => {
    it("resolves both Commonlib and SyncGuard English labels", () => {
        expect(getConfName("liveSync")).toBe("Sync Mode");
        expect(getConfig("encrypt")).toMatchObject({
            name: "End-to-End Encryption",
            desc: "Encrypt contents on the remote database. If you use the plugin's synchronization feature, enabling this is recommended.",
        });
        expect(getConfName("syncGuardEnabled")).toBe("Enable SyncGuard");
        expect(getConfig("syncGuardMinimumFiles")).toMatchObject({
            name: "SyncGuard minimum files",
        });
    });
});
