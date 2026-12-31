import DiffMatchPatch from "diff-match-patch";
import { Modal } from "obsidian";
import type { App } from "obsidian";
import { Conflicts } from "@/sync/conflicts";

export * as ConflictModal from "@/ui/conflict-modal";

export async function open(app: App, context: Conflicts.Context): Promise<Conflicts.Choice> {
  return await new Promise<Conflicts.Choice>((resolve) => {
    let choice: Conflicts.Choice = { kind: "cancel" };
    const modal = new Modal(app);
    modal.setTitle(`Resolve conflict: ${context.path}`);

    const meta = modal.contentEl.createDiv({ cls: "kagami-conflict-meta" });
    for (const [label, note] of [
      ["Local", context.local],
      ["Remote", context.remote],
    ] as const) {
      meta.createEl("p", { text: `${label} modified: ${new Date(note.mtime).toLocaleString()} (${note.size} bytes)` });
    }

    if (context.content.kind === "text") {
      renderDiff(modal.contentEl, context.content.local, context.content.remote);
    } else {
      modal.contentEl.createEl("p", {
        cls: "setting-item-description",
        text: "Binary file conflict. Choose whether to keep the local or remote version.",
      });
    }

    const actions = modal.contentEl.createDiv({ cls: "modal-button-container" });
    const addButton = (label: string, next: Conflicts.Choice, cls: string) => {
      actions.createEl("button", { text: label, cls, attr: { type: "button" } }).addEventListener("click", () => {
        choice = next;
        modal.close();
      });
    };
    addButton("Keep local", { kind: "keep-local" }, "mod-cta");
    addButton("Keep remote", { kind: "keep-remote" }, "");
    if (context.content.kind === "text") {
      const content = Conflicts.concat(context.path, context.content.local, context.content.remote);
      addButton("Keep both", { kind: "keep-both", content }, "");
    }
    addButton("Decide later", { kind: "cancel" }, "");

    modal.onClose = () => {
      resolve(choice);
    };
    modal.open();
  });
}

function renderDiff(container: HTMLElement, localText: string, remoteText: string): void {
  const dmp = new DiffMatchPatch();
  const diffs = dmp.diff_main(localText, remoteText);
  dmp.diff_cleanupSemantic(diffs);
  const pre = container.createEl("pre", { cls: "kagami-conflict-diff" });
  for (const [op, segment] of diffs) {
    if (op === DiffMatchPatch.DIFF_DELETE) pre.createEl("del", { cls: "kagami-diff-del", text: segment });
    else if (op === DiffMatchPatch.DIFF_INSERT) pre.createEl("ins", { cls: "kagami-diff-ins", text: segment });
    else pre.createSpan({ text: segment });
  }
}
