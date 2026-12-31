import { describe, expect, it } from "bun:test";
import { ConnectionStringParser } from "@vrtmrz/livesync-commonlib/compat/common/connection-string";
import { DEFAULT_SETTINGS, REMOTE_COUCHDB, RemoteTypes } from "@vrtmrz/livesync-commonlib/compat/common/types";
import { assertCouchDBSettings, omitUnsupportedRemoteSettings } from "./remote-configuration";

function couchDBProfile() {
  return {
    id: "couch",
    name: "CouchDB",
    uri: ConnectionStringParser.serialize({
      type: "couchdb",
      settings: { ...DEFAULT_SETTINGS, couchDB_URI: "https://database.example", couchDB_DBNAME: "vault" },
    }),
    isEncrypted: false,
  };
}

describe("CouchDB settings boundary", () => {
  it("accepts CouchDB profiles and partial ordinary settings", () => {
    expect(() => assertCouchDBSettings({ remoteConfigurations: { couch: couchDBProfile() } })).not.toThrow();
    expect(() => assertCouchDBSettings({ syncOnSave: true })).not.toThrow();
  });

  it.each(Object.values(RemoteTypes).filter((type) => type !== REMOTE_COUCHDB))(
    "rejects the unsupported remote type %s",
    (remoteType) => {
      expect(() => assertCouchDBSettings({ remoteType })).toThrow("Only CouchDB connections are supported.");
    },
  );

  it("rejects malformed profiles rather than accepting them as CouchDB", () => {
    expect(() =>
      assertCouchDBSettings({ remoteConfigurations: { broken: { ...couchDBProfile(), uri: "invalid" } } }),
    ).toThrow();
  });

  it("preserves encrypted profiles until the settings service can decrypt them", () => {
    const encrypted = { ...couchDBProfile(), uri: "opaque-encrypted-connection", isEncrypted: true };
    const exported = { activeConfigurationId: "couch", remoteConfigurations: { couch: encrypted } };
    expect(() => assertCouchDBSettings(exported)).not.toThrow();
    omitUnsupportedRemoteSettings(exported);
    expect(exported.remoteConfigurations.couch).toBe(encrypted);
    expect(exported.activeConfigurationId).toBe("couch");
  });

  it("omits retired credentials from an export copy without changing stored settings", () => {
    const saved = {
      ...DEFAULT_SETTINGS,
      accessKey: "retired-secret",
      P2P_managedToken: "retired-token",
      couchDB_PASSWORD: "couch-secret",
      activeConfigurationId: "couch",
      remoteConfigurations: { couch: couchDBProfile() },
    };
    const exported = { ...saved };
    omitUnsupportedRemoteSettings(exported);
    expect(exported).not.toHaveProperty("accessKey");
    expect(exported).not.toHaveProperty("P2P_managedToken");
    expect(exported.couchDB_PASSWORD).toBe("couch-secret");
    expect(exported.activeConfigurationId).toBe("couch");
    expect(saved.accessKey).toBe("retired-secret");
    expect(saved.P2P_managedToken).toBe("retired-token");
  });
});
