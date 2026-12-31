import { describe, expect, it } from "bun:test";
import { CouchAuth } from "@/couchdb/auth";
import { Settings } from "@/domain/settings";

describe("settings parsing and legacy migration", () => {
  it.each([
    { label: "liveSync flag", input: { liveSync: true }, expected: { kind: "live" } },
    {
      label: "periodicReplication flag",
      input: { liveSync: false, periodicReplication: true, periodicReplicationInterval: 45 },
      expected: { kind: "periodic", intervalMs: 45_000 },
    },
    {
      label: "syncOnSave event flag",
      input: { liveSync: false, periodicReplication: false, syncOnSave: true },
      expected: { kind: "on-events" },
    },
    {
      label: "explicitly disabled live and periodic flags",
      input: { liveSync: false, periodicReplication: false },
      expected: { kind: "manual" },
    },
  ])("migrates legacy $label into discriminated SyncMode", ({ input, expected }) => {
    const settings = Settings.Stored.parse(input);
    expect(Settings.syncMode(settings)).toEqual(expected);
  });

  it("migrates legacy conflict policy booleans without overriding explicit conflictPolicy", () => {
    expect(Settings.Stored.parse({ resolveConflictsByNewerFile: true }).conflictPolicy).toBe("newer");
    expect(Settings.Stored.parse({ disableMarkdownAutoMerge: true }).conflictPolicy).toBe("ask");
    expect(Settings.Stored.parse({ resolveConflictsByNewerFile: true, conflictPolicy: "ask" }).conflictPolicy).toBe(
      "ask",
    );
  });

  it("recovers valid defaults when persisted fields have out-of-range or corrupted values", () => {
    const parsed = Settings.Stored.parse({
      isConfigured: true,
      couchDB_URI: "https://sync.example.test///",
      couchDB_DBNAME: "///notes",
      periodicReplicationInterval: 1,
      syncGuardMinimumFiles: 0,
    });
    expect(parsed.periodicReplicationInterval).toBe(Settings.DEFAULT.periodicReplicationInterval);
    expect(parsed.syncGuardMinimumFiles).toBe(Settings.DEFAULT.syncGuardMinimumFiles);
    expect(Settings.databaseUrl(parsed)).toBe("https://sync.example.test/notes");
    expect(Settings.isConnected(parsed)).toBe(true);
  });

  it("resolves discriminated CouchAuth and EncryptionConfig without ambiguous optional state", () => {
    const unauth = Settings.Stored.parse({ encrypt: false });
    expect(CouchAuth.fromSettings(unauth)).toEqual({ kind: "none" });
    expect(Settings.encryption(unauth)).toEqual({ kind: "none" });

    const basic = Settings.Stored.parse({
      couchDB_USER: "alice",
      couchDB_PASSWORD: "secret",
      encrypt: true,
      passphrase: "vault-passphrase",
      idDerivationVersion: 1,
      idDerivationKey: "a".repeat(64),
    });
    expect(CouchAuth.fromSettings(basic)).toEqual({ kind: "basic", username: "alice", password: "secret" });
    expect(Settings.encryption(basic)).toEqual({
      kind: "hkdf",
      passphrase: "vault-passphrase",
      obfuscatePaths: true,
      idKey: "a".repeat(64),
      acceptUnencryptedContent: false,
    });

    const jwt = Settings.Stored.parse({
      useJWT: true,
      jwtAlgorithm: "ES256",
      jwtKey: "pem-key",
      jwtKid: "kid-1",
      jwtSub: "sub-1",
      jwtExpDuration: 15,
    });
    expect(CouchAuth.fromSettings(jwt)).toEqual({
      kind: "jwt",
      algorithm: "ES256",
      key: "pem-key",
      kid: "kid-1",
      sub: "sub-1",
      expMinutes: 15,
    });
  });

  it("splits both legacy pipe-bracket and newline ignore lists and joins canonically", () => {
    expect(Settings.ignorePatterns(Settings.Stored.parse({ syncIgnoreRegEx: "^\\.git/|[]|\\.tmp$" }))).toEqual([
      "^\\.git/",
      "\\.tmp$",
    ]);
    expect(Settings.ignorePatterns(Settings.Stored.parse({ syncIgnoreRegEx: "foo\n\n  bar  \n" }))).toEqual([
      "foo",
      "bar",
    ]);
    expect(Settings.joinIgnorePatterns(["^a$", "^b$"])).toBe("^a$|[]|^b$");
  });
});
