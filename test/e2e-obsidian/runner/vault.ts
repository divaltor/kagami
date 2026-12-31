import {
  createTemporaryVault as createGenericTemporaryVault,
  type TemporaryVault,
} from "@vrtmrz/obsidian-test-session";

export type { TemporaryVault };

export async function createTemporaryVault(prefix = "kagami-e2e-"): Promise<TemporaryVault> {
  return await createGenericTemporaryVault({
    prefix,
    pluginIds: ["kagami"],
    idPrefix: "kagami-e2e",
  });
}
