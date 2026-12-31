import { Modal } from "@/deps.ts";
import type { App } from "@/deps.ts";
import { $msg as translate } from "@/common/translation";
import { ProgressFragment } from "@vrtmrz/obsidian-plugin-kit/progress";
import type { DatabaseDiagnosticDialogOptions } from "@/service-features/database-diagnostic-dialog-types";
import type { DatabaseDiagnosticOutput, DatabaseDiagnosticProgress } from "@/service-features/database-diagnostics";
import type { DiagnosticNameMode } from "@vrtmrz/livesync-commonlib/diagnostics";

type Phase = "choice" | "running" | "result" | "failed";

/** Lets the user choose, run, follow, and export one database inspection. */
export class DatabaseDiagnosticModal extends Modal {
  private phase: Phase = "choice";
  private nameMode: DiagnosticNameMode = "pseudonym";
  private includeRemote = true;
  private output?: DatabaseDiagnosticOutput;
  private selectedFormat = "";
  private progressHost?: HTMLDivElement;
  private currentProgress?: DatabaseDiagnosticProgress;
  private progressFragment?: ProgressFragment;
  private lastProgressRender = 0;
  private progressTimer?: number;
  private disposed = false;
  private resolve?: () => void;

  constructor(
    app: App,
    private readonly options: DatabaseDiagnosticDialogOptions,
  ) {
    super(app);
  }

  openAndWait(): Promise<void> {
    return new Promise((resolve) => {
      this.resolve = resolve;
      this.open();
    });
  }

  override onOpen() {
    this.titleEl.setText(
      this.options.kind === "integrity" ? translate("Inspect database integrity") : translate("Analyse database usage"),
    );
    this.modalEl.setCssStyles({ display: "flex", flexDirection: "column" });
    this.contentEl.setCssStyles({ display: "flex", flexDirection: "column", minHeight: "0", gap: "var(--size-4-2)" });
    this.render();
  }

  override onClose() {
    this.disposed = true;
    if (this.progressTimer !== undefined) window.clearTimeout(this.progressTimer);
    this.progressTimer = undefined;
    this.options.cancel();
    this.contentEl.empty();
    this.resolve?.();
    this.resolve = undefined;
  }

  private controls(parent: HTMLElement) {
    const row = parent.createDiv({ cls: "modal-button-container" });
    row.setCssStyles({ flexWrap: "wrap" });
    return row;
  }

  private radioGroup<T extends string>(
    parent: HTMLElement,
    legend: string,
    name: string,
    choices: [T, string][],
    current: T,
    onChange: (value: T) => void,
  ) {
    const fieldset = parent.createEl("fieldset", { cls: "kagami-fieldset" });
    fieldset.createEl("legend", { text: legend });
    const list = fieldset.createDiv({ cls: "op-flex" });
    list.setCssStyles({ flexWrap: "wrap", gap: "var(--size-4-2) var(--size-4-4)" });
    for (const [value, caption] of choices) {
      const label = list.createEl("label", { cls: "kagami-check-label" });
      const input = label.createEl("input", { attr: { type: "radio", name, value } });
      input.checked = value === current;
      input.addEventListener("change", () => {
        if (input.checked) onChange(value);
      });
      label.createSpan({ text: caption });
    }
  }

  private render() {
    const el = this.contentEl;
    el.empty();
    el.dataset.diagnosticPhase = this.phase;
    const close = () => this.close();
    switch (this.phase) {
      case "choice": {
        el.createEl("p", {
          text: translate(
            "Pseudonyms include a public salt, so guessed paths can be checked. Original names include private filenames. Reports omit file contents and credentials.",
          ),
        });
        el.createEl("p", {
          text:
            this.options.kind === "usage"
              ? translate(
                  "Read available local revisions and report their Chunk references. Settings are left unchanged.",
                )
              : translate(
                  "Inspect normal-file Metadata, current conflicts, and suspect content against the Vault. Remote inspection supports CouchDB. Older history is excluded; findings do not authorise deletion.",
                ),
        });
        this.radioGroup<DiagnosticNameMode>(
          el,
          translate("Names in this report"),
          "database-diagnostic-name-mode",
          [
            ["pseudonym", translate("Pseudonyms (recommended)")],
            ["original", translate("Original names")],
          ],
          this.nameMode,
          (value) => (this.nameMode = value),
        );
        if (this.options.kind === "integrity") {
          const label = el.createEl("label", { cls: "kagami-check-label" });
          const input = label.createEl("input", { attr: { type: "checkbox" } });
          input.checked = this.includeRemote;
          input.addEventListener("change", () => (this.includeRemote = input.checked));
          label.createSpan({ text: translate("Include remote database") });
        }
        const row = this.controls(el);
        row
          .createEl("button", { text: translate("Cancel"), attr: { type: "button" } })
          .addEventListener("click", close);
        row
          .createEl("button", { cls: "mod-cta", text: translate("Begin inspection"), attr: { type: "button" } })
          .addEventListener("click", () => void this.begin());
        return;
      }
      case "running": {
        this.progressHost = el.createDiv({ attr: { role: "status", "aria-live": "polite" } });
        const status = el.createEl("p", { cls: "kagami-status-note", attr: { role: "status" } });
        const row = this.controls(el);
        const cancel = row.createEl("button", { text: translate("Cancel inspection"), attr: { type: "button" } });
        cancel.addEventListener("click", () => {
          cancel.disabled = true;
          status.setText(translate("Cancelling inspection…"));
          this.options.cancel();
        });
        return;
      }
      case "result": {
        const output = this.output!;
        el.createEl("p", {
          attr: { role: "status" },
          text: {
            complete: translate("Inspection completed. Review the findings and coverage before sharing."),
            partial: translate(
              "Inspection partially completed. Some information could not be checked; review the reported reasons.",
            ),
            failed: translate("Inspection failed. The report records the available evidence and reasons."),
            cancelled: translate("Inspection cancelled. The report contains only the evidence collected so far."),
          }[output.status],
        });
        el.createEl("p", {
          text:
            output.nameMode === "pseudonym"
              ? translate("This report uses temporary pseudonyms. Counts and relationships remain visible.")
              : translate("This report contains original paths and identifiers. Review them before sharing."),
        });
        if (this.options.kind === "usage" && output.status !== "complete") {
          el.createEl("p", {
            text: translate(
              "Partial Usage results are available as JSON so their coverage and reasons stay with the rows.",
            ),
          });
        }
        const textarea = el.createEl("textarea", {
          cls: "kagami-code-box",
          attr: { readonly: "", rows: "16", "aria-label": translate("Diagnostic report") },
        });
        const selected = () => output.artifacts.find((a) => a.format === this.selectedFormat);
        this.radioGroup(
          el,
          translate("Report format"),
          "database-diagnostic-format",
          output.artifacts.map((a): [string, string] => [a.format, a.format.toUpperCase()]),
          this.selectedFormat,
          (value) => {
            this.selectedFormat = value;
            textarea.value = selected()?.content ?? "";
          },
        );
        // Keep the format choice above the report, as before.
        el.appendChild(textarea);
        textarea.value = selected()?.content ?? "";
        textarea.setCssStyles({
          minHeight: "0",
          resize: "vertical",
        });
        const actionStatus = el.createEl("p", { cls: "kagami-status-note", attr: { role: "status" } });
        const row = this.controls(el);
        row
          .createEl("button", { text: translate("Copy report"), attr: { type: "button" } })
          .addEventListener("click", () => {
            const artifact = selected();
            if (!artifact) return;
            const owner = el.ownerDocument.defaultView;
            void (async () => {
              try {
                await owner?.navigator.clipboard.writeText(artifact.content);
                actionStatus.setText(translate("Report copied."));
              } catch {
                actionStatus.setText(translate("Copy failed. Select the report text and copy it manually."));
              }
            })();
          });
        row
          .createEl("button", { text: translate("Save report"), attr: { type: "button" } })
          .addEventListener("click", () => {
            const artifact = selected();
            if (!artifact) return;
            const url = URL.createObjectURL(new Blob([artifact.content], { type: "text/plain;charset=utf-8" }));
            const link = el.createEl("a", { attr: { href: url, download: artifact.filename } });
            link.click();
            link.remove();
            window.setTimeout(() => URL.revokeObjectURL(url), 1000);
            actionStatus.setText(
              translate(
                "Download requested. You can also copy the report if downloads are unavailable on this device.",
              ),
            );
          });
        row.createEl("button", { text: translate("Close"), attr: { type: "button" } }).addEventListener("click", close);
        return;
      }
      case "failed": {
        el.createEl("p", {
          attr: { role: "status" },
          text: translate("The inspection could not finish. Close this dialogue and try again after database startup."),
        });
        const row = this.controls(el);
        row.createEl("button", { text: translate("Close"), attr: { type: "button" } }).addEventListener("click", close);
        return;
      }
    }
  }

  private async begin() {
    if (this.phase !== "choice") return;
    const options = this.options;
    this.phase = "running";
    this.currentProgress = undefined;
    this.progressFragment = undefined;
    this.render();
    this.updateProgress({
      phase: options.kind === "usage" ? "usage" : "metadata",
      source: options.kind === "integrity" ? "local" : undefined,
      processed: 0,
      elapsedMs: 0,
    });
    try {
      const result = await options.run(
        this.nameMode,
        (progress) => {
          if (!this.disposed) this.updateProgress(progress);
        },
        this.includeRemote,
      );
      if (this.disposed) return;
      this.finishProgress(result.status);
      this.output = result;
      this.selectedFormat = result.artifacts[0].format;
      this.phase = "result";
    } catch {
      if (this.disposed) return;
      this.phase = "failed";
    }
    if (this.progressTimer !== undefined) window.clearTimeout(this.progressTimer);
    this.progressTimer = undefined;
    this.render();
  }

  private finishProgress(status: DatabaseDiagnosticOutput["status"]) {
    if (status === "cancelled") this.progressFragment?.cancel();
    else this.progressFragment?.complete();
  }

  private updateProgress(progress: DatabaseDiagnosticProgress, force = false) {
    const host = this.progressHost;
    if (!host || this.phase !== "running") return;
    const stageChanged =
      this.currentProgress?.phase !== progress.phase || this.currentProgress?.source !== progress.source;
    const stageFinished =
      progress.totalIsFinal !== false && progress.total !== undefined && progress.processed === progress.total;
    this.currentProgress = progress;
    const now = performance.now();
    if (!force && !stageChanged && !stageFinished && now - this.lastProgressRender < 100) {
      this.progressTimer ??= window.setTimeout(
        () => {
          this.progressTimer = undefined;
          if (!this.disposed && this.currentProgress) this.updateProgress(this.currentProgress, true);
        },
        100 - (now - this.lastProgressRender),
      );
      return;
    }
    if (this.progressTimer !== undefined) window.clearTimeout(this.progressTimer);
    this.progressTimer = undefined;
    this.lastProgressRender = now;
    const phaseTitle =
      progress.phase === "usage"
        ? translate("Reading revisions")
        : progress.phase === "accounting"
          ? translate("Calculating database usage")
          : progress.phase === "metadata"
            ? "Metadata"
            : "Content";
    const title = `${phaseTitle}${progress.source ? ` · ${progress.source}` : ""}`;
    const unit =
      progress.phase === "usage"
        ? "revisions"
        : progress.phase === "accounting"
          ? "items"
          : progress.phase === "metadata"
            ? "documents"
            : "groups";
    const total = progress.total ?? 0;
    const note = `${(progress.elapsedMs / 1000).toFixed(1)} s elapsed${
      progress.totalIsFinal === false ? ` · ${translate("Discovering revisions")}` : ""
    }`;
    if (stageChanged) {
      this.progressFragment?.complete();
      this.progressFragment = new ProgressFragment({
        value: progress.processed,
        total,
        title,
        note,
        autoComplete: false,
        document: host.ownerDocument,
        formatNumeric: (snapshot) =>
          `${snapshot.value} / ${this.currentProgress?.total === undefined ? "—" : snapshot.total} ${unit}`,
      });
      host.replaceChildren(this.progressFragment.fragment);
      return;
    }
    this.progressFragment?.update({ value: progress.processed, total, title, note });
  }
}

export function openDatabaseDiagnosticModal(app: App, options: DatabaseDiagnosticDialogOptions): Promise<void> {
  return new DatabaseDiagnosticModal(app, options).openAndWait();
}
