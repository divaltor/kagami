import DiffMatchPatch from "diff-match-patch";
import { Modal } from "@/deps";
import type { App } from "@/deps";
import type { ConflictChoice } from "@/domain/types";
import { concatConflictText } from "@/sync/conflicts";
import type { ConflictContext } from "@/sync/conflicts";

function formatTimestamp(ms: number): string {
  return new Date(ms).toLocaleString();
}

function renderDiffView(container: HTMLElement, localText: string, remoteText: string): void {
  const dmp = new DiffMatchPatch();
  const diffs = dmp.diff_main(localText, remoteText);
  dmp.diff_cleanupSemantic(diffs);

  const pre = container.createEl("pre", { cls: "kagami-conflict-diff" });
  for (const [op, segment] of diffs) {
    if (op === -1) {
      pre.createEl("del", { cls: "kagami-diff-del", text: segment });
    } else if (op === 1) {
      pre.createEl("ins", { cls: "kagami-diff-ins", text: segment });
    } else {
      pre.createSpan({ text: segment });
    }
  }
}

export async function openConflictModal(app: App, ctx: ConflictContext): Promise<ConflictChoice> {
  return await new Promise<ConflictChoice>((resolve) => {
    let settled = false;
    const finish = (choice: ConflictChoice) => {
      if (settled) return;
      settled = true;
      resolve(choice);
    };

    const modal = new Modal(app);
    modal.setTitle(`Resolve conflict: ${ctx.path}`);

    const meta = modal.contentEl.createDiv({ cls: "kagami-conflict-meta" });
    meta.createEl("p", {
      text: `Local modified: ${formatTimestamp(ctx.localDoc.mtime)} (${ctx.localDoc.size} bytes)`,
    });
    meta.createEl("p", {
      text: `Remote modified: ${formatTimestamp(ctx.remoteDoc.mtime)} (${ctx.remoteDoc.size} bytes)`,
    });

    if (ctx.isBinary || ctx.localText === undefined || ctx.remoteText === undefined) {
      modal.contentEl.createEl("p", {
        cls: "setting-item-description",
        text: "Binary file conflict. Choose whether to keep the local or remote version.",
      });
    } else {
      renderDiffView(modal.contentEl, ctx.localText, ctx.remoteText);
    }

    const actions = modal.contentEl.createDiv({ cls: "modal-button-container" });
    const addButton = (label: string, choice: ConflictChoice, primary = false) => {
      actions
        .createEl("button", {
          text: label,
          cls: primary ? "mod-cta" : "",
          attr: { type: "button" },
        })
        .addEventListener("click", () => {
          finish(choice);
          modal.close();
        });
    };

    addButton("Keep local", { kind: "keep-local" }, true);
    addButton("Keep remote", { kind: "keep-remote" });
    if (!ctx.isBinary && ctx.localText !== undefined && ctx.remoteText !== undefined) {
      addButton("Keep both", {
        kind: "keep-both",
        content: concatConflictText(ctx.path, ctx.localText, ctx.remoteText),
      });
    }
    addButton("Decide later", { kind: "cancel" });

    modal.onClose = () => {
      finish({ kind: "cancel" });
    };
    modal.open();
  });
}
