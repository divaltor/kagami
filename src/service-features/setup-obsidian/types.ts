import type { NecessaryServices } from "@vrtmrz/livesync-commonlib/compat/interfaces/service-module";

export type SetupFeatureHost = NecessaryServices<"API" | "UI" | "setting", never>;
