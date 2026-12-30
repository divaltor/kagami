import { describe, expect, it } from "bun:test";
import { inspectTroubleshootingDocs } from "./inspect-troubleshooting-docs";

describe("troubleshooting documentation contract", () => {
    it("uses current English UI labels and resolves every local guide reference", async () => {
        const result = await inspectTroubleshootingDocs();

        expect(result.checkedFiles).toEqual(["docs/troubleshooting.md", "docs/recovery.md"]);
        expect(result.checkedLocalReferences).toBeGreaterThan(0);
        expect(result.errors).toEqual([]);
        expect(result.ok).toBe(true);
    });
});
