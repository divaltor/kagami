import { describe, expect, it } from "bun:test";
import {
  DEFAULT_KAGAMI_SETTINGS,
  getCouchDbUrl,
  isConnectionConfigured,
  joinIgnorePatterns,
  parseSettings,
  resolveCouchAuth,
  resolveEncryptionConfig,
  resolveSyncMode,
  splitIgnorePatterns,
} from "./settings";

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
    const settings = parseSettings(input);
    expect(resolveSyncMode(settings)).toEqual(expected);
  });

  it("migrates legacy conflict policy booleans without overriding explicit conflictPolicy", () => {
    expect(parseSettings({ resolveConflictsByNewerFile: true }).conflictPolicy).toBe("newer");
    expect(parseSettings({ disableMarkdownAutoMerge: true }).conflictPolicy).toBe("ask");
    expect(parseSettings({ resolveConflictsByNewerFile: true, conflictPolicy: "ask" }).conflictPolicy).toBe("ask");
  });

  it("recovers valid defaults when persisted fields have out-of-range or corrupted values", () => {
    const parsed = parseSettings({
      isConfigured: true,
      couchDB_URI: "https://sync.example.test///",
      couchDB_DBNAME: "///notes",
      periodicReplicationInterval: 1,
      syncGuardMinimumFiles: 0,
    });
    expect(parsed.periodicReplicationInterval).toBe(DEFAULT_KAGAMI_SETTINGS.periodicReplicationInterval);
    expect(parsed.syncGuardMinimumFiles).toBe(DEFAULT_KAGAMI_SETTINGS.syncGuardMinimumFiles);
    expect(getCouchDbUrl(parsed)).toBe("https://sync.example.test/notes");
    expect(isConnectionConfigured(parsed)).toBe(true);
  });

  it("resolves discriminated CouchAuth and EncryptionConfig without ambiguous optional state", () => {
    const unauth = parseSettings({ encrypt: false });
    expect(resolveCouchAuth(unauth)).toEqual({ kind: "none" });
    expect(resolveEncryptionConfig(unauth)).toEqual({ kind: "none" });

    const basic = parseSettings({
      couchDB_USER: "alice",
      couchDB_PASSWORD: "secret",
      encrypt: true,
      passphrase: "vault-passphrase",
      idDerivationVersion: 1,
      idDerivationKey: "a".repeat(64),
    });
    expect(resolveCouchAuth(basic)).toEqual({ kind: "basic", username: "alice", password: "secret" });
    expect(resolveEncryptionConfig(basic)).toEqual({
      kind: "hkdf",
      passphrase: "vault-passphrase",
      obfuscatePaths: true,
      idDerivationKey: "a".repeat(64),
      acceptUnencryptedContent: false,
    });

    const jwt = parseSettings({
      useJWT: true,
      jwtAlgorithm: "ES256",
      jwtKey: "pem-key",
      jwtKid: "kid-1",
      jwtSub: "sub-1",
      jwtExpDuration: 15,
    });
    expect(resolveCouchAuth(jwt)).toEqual({
      kind: "jwt",
      algorithm: "ES256",
      key: "pem-key",
      kid: "kid-1",
      sub: "sub-1",
      expMinutes: 15,
    });
  });

  it("splits both legacy pipe-bracket and newline ignore lists and joins canonically", () => {
    expect(splitIgnorePatterns("^\\.git/|[]|\\.tmp$")).toEqual(["^\\.git/", "\\.tmp$"]);
    expect(splitIgnorePatterns("foo\n\n  bar  \n")).toEqual(["foo", "bar"]);
    expect(joinIgnorePatterns(["^a$", "^b$"])).toBe("^a$|[]|^b$");
  });
});
