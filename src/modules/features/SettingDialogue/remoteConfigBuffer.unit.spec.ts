import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS, REMOTE_COUCHDB, } from "@vrtmrz/livesync-commonlib/compat/common/types";
import { syncActivatedRemoteSettings } from "./remoteConfigBuffer";

describe("syncActivatedRemoteSettings", () => {

    it("should clear stale dirty values from a previous connection", () => {
        const target = {
            ...DEFAULT_SETTINGS,
            remoteType: REMOTE_COUCHDB,
            activeConfigurationId: "remote-couchdb",
            couchDB_URI: "https://edited.invalid",
            couchDB_USER: "edited-user",
            couchDB_PASSWORD: "edited-pass",
            couchDB_DBNAME: "edited-db",
        };
        const source = {
            ...DEFAULT_SETTINGS,
            remoteType: REMOTE_COUCHDB,
            activeConfigurationId: "remote-couchdb",
            couchDB_URI: "https://current.example.test",
            couchDB_USER: "current-user",
            couchDB_PASSWORD: "current-pass",
            couchDB_DBNAME: "current-db",
        };

        syncActivatedRemoteSettings(target, source);

        expect(target.couchDB_URI).toBe("https://current.example.test");
        expect(target.couchDB_USER).toBe("current-user");
        expect(target.couchDB_PASSWORD).toBe("current-pass");
        expect(target.couchDB_DBNAME).toBe("current-db");
    });
});
