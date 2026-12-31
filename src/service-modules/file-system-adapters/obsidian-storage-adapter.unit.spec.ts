import { describe, expect, it, vi } from "bun:test";
import type { App } from "obsidian";
import { ObsidianStorageAdapter } from "./obsidian-storage-adapter";

describe("ObsidianStorageAdapter", () => {
  it("floors write-option timestamps before calling Obsidian storage methods", async () => {
    const write = vi.fn().mockResolvedValue(undefined);
    const writeBinary = vi.fn().mockResolvedValue(undefined);
    const append = vi.fn().mockResolvedValue(undefined);
    const app = {
      vault: {
        getAbstractFileByPath: () => ({}),
        adapter: {
          write,
          writeBinary,
          append,
        },
      },
    } as unknown as App;
    const adapter = new ObsidianStorageAdapter(app);
    const options = { ctime: 1_778_511_180_024.462, mtime: 1_778_511_180_999.913 };
    const expectedOptions = { ctime: 1_778_511_180_024, mtime: 1_778_511_180_999 };

    await adapter.write("note.md", "text", options);
    await adapter.writeBinary("image.bin", new ArrayBuffer(0), options);
    await adapter.append("log.md", "text", options);

    expect(write).toHaveBeenCalledWith("note.md", "text", expectedOptions);
    expect(writeBinary).toHaveBeenCalledWith("image.bin", expect.any(ArrayBuffer), expectedOptions);
    expect(append).toHaveBeenCalledWith("log.md", "text", expectedOptions);
    expect(options).toEqual({ ctime: 1_778_511_180_024.462, mtime: 1_778_511_180_999.913 });
  });
});
