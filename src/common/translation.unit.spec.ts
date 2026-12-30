import { describe, expect, it } from "bun:test";
import { englishMessageTranslator } from "@vrtmrz/livesync-commonlib/context";
import { $msg, translateLiveSyncMessage } from "@/common/translation";

describe("English message catalogue", () => {
    it("retains typed placeholder substitution", () => {
        expect($msg("moduleCheckRemoteSize.optionIncreaseLimit", { newMax: "800" })).toBe("Increase to 800 MB");
        expect($msg("More actions for ${DEVICE}", { DEVICE: "phone $&" })).toBe("More actions for phone $&");
    });

    it("keeps the active-file path compatibility warning concise", () => {
        const oversizedComponent = `${"界".repeat(86)} (258 bytes)`;

        expect(
            $msg("moduleLog.pathComponentTooLong", {
                maxBytes: "255",
                components: oversizedComponent,
            })
        ).toBe(
            "This path contains a file or folder name longer than 255 UTF-8 bytes. It may not work on some Android and Linux file systems."
        );
    });

    it("falls back to Commonlib English when the application catalogue does not override a key", () => {
        expect(translateLiveSyncMessage("Active Remote Type")).toBe(englishMessageTranslator("Active Remote Type"));
    });

    it("directs a compatibility pause to the dedicated review workflow", () => {
        expect(translateLiveSyncMessage("Replicator.Message.VersionUpFlash")).toBe(
            "Remote synchronisation is paused for compatibility review. Run the 'Review why synchronisation is paused' command for details and available actions."
        );
    });

    it("resolves application-owned English messages without extending Commonlib", () => {
        expect($msg("This file has unresolved conflicts.")).toBe("This file has unresolved conflicts.");
        expect($msg("Connection settings")).toBe("Connection settings");
        expect($msg("Saved connections")).toBe("Saved connections");
        expect(
            $msg("This file has ${COUNT} unresolved versions. They will be reviewed one pair at a time.", {
                COUNT: "3",
            })
        ).toBe("This file has 3 unresolved versions. They will be reviewed one pair at a time.");
        expect(translateLiveSyncMessage("This file has unresolved conflicts.")).toBe(
            "This file has unresolved conflicts."
        );
    });
});
