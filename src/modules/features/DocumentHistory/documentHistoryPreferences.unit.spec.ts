import { describe, expect, it, vi } from "bun:test";
import {
    DOCUMENT_HISTORY_PREFERENCE_KEYS,
    loadDocumentHistoryPreference,
    saveDocumentHistoryPreference,
} from "./documentHistoryPreferences.ts";

function createAppStorage() {
    return {
        loadLocalStorage: vi.fn<(key: string) => unknown>(),
        saveLocalStorage: vi.fn<(key: string, value: unknown | null) => void>(),
    };
}

describe("document history preferences", () => {
    it("loads and saves Vault-scoped preferences", () => {
        const app = createAppStorage();
        app.loadLocalStorage.mockReturnValue("1");

        expect(loadDocumentHistoryPreference(app as never, DOCUMENT_HISTORY_PREFERENCE_KEYS.diffOnly)).toBe(true);
        saveDocumentHistoryPreference(app as never, DOCUMENT_HISTORY_PREFERENCE_KEYS.highlightDiff, true);
        saveDocumentHistoryPreference(app as never, DOCUMENT_HISTORY_PREFERENCE_KEYS.highlightDiff, false);

        expect(app.loadLocalStorage).toHaveBeenCalledWith("ols-history-diffonly");
        expect(app.saveLocalStorage).toHaveBeenNthCalledWith(1, "ols-history-highlightdiff", "1");
        expect(app.saveLocalStorage).toHaveBeenNthCalledWith(2, "ols-history-highlightdiff", null);
    });
});
