import {
  startObsidianPluginSession,
  type ObsidianPluginSession,
  type StartObsidianPluginSessionOptions,
} from "@vrtmrz/obsidian-test-session";

export type StartObsidianKagamiSessionOptions = Omit<StartObsidianPluginSessionOptions, "pluginId" | "artifactRoot"> & {
  artifactRoot?: string;
};

export async function startObsidianKagamiSession(
  options: StartObsidianKagamiSessionOptions,
): Promise<ObsidianPluginSession> {
  return await startObsidianPluginSession({
    ...options,
    pluginId: "kagami",
    artifactRoot: options.artifactRoot ?? process.cwd(),
  });
}
