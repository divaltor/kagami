/// <reference lib="webworker" />

import { serveBackgroundWorker } from "./serve-background-worker.ts";

serveBackgroundWorker(self);
