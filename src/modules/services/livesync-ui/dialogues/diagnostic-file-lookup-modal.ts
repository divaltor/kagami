import { Modal, Platform } from "@/deps.ts";
import type { App } from "@/deps.ts";
import { $msg as translate } from "@/common/translation";
import type {
  DiagnosticFileCandidate,
  DiagnosticFileLookupDialogOptions,
  DiagnosticFileLookupResult,
} from "@/service-features/diagnostic-file-lookup-types";
import type { DatabaseDiagnosticOutput } from "@/service-features/database-diagnostics";

type Phase = "input" | "running" | "results" | "report";

/** Finds local files that match a report path pseudonym and prepares a follow-up report. */
export class DiagnosticFileLookupModal extends Modal {
  private phase: Phase = "input";
  private token = "";
  private completedToken?: string;
  private processed = 0;
  private cancelling = false;
  private preparingReport = false;
  private lookupResult?: DiagnosticFileLookupResult;
  private output?: DatabaseDiagnosticOutput;
  private selectedFormat = "";
  private actionStatus = "";
  private disposed = false;
  private runningStatusEl?: HTMLElement;
  private resolve?: () => void;

  constructor(
    app: App,
    private readonly options: DiagnosticFileLookupDialogOptions,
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
    this.titleEl.setText(translate("Find a file from a report pseudonym"));
    this.modalEl.setCssStyles({ display: "flex", flexDirection: "column" });
    this.contentEl.setCssStyles({
      display: "flex",
      flexDirection: "column",
      minHeight: "0",
      gap: "var(--size-4-2)",
    });
    this.render();
  }

  override onClose() {
    this.disposed = true;
    this.options.cancel();
    this.contentEl.empty();
    this.resolve?.();
    this.resolve = undefined;
  }

  private lookupStatus(): string {
    if (this.phase === "running") {
      return this.cancelling
        ? translate("Cancelling local search. Checked ${COUNT} entries.", { COUNT: `${this.processed}` })
        : translate("Checked ${COUNT} local entries.", { COUNT: `${this.processed}` });
    }
    const result = this.lookupResult;
    if (!result) return "";
    if (!result.valid) return translate("Enter a valid report path pseudonym.");
    if (result.status === "cancelled") return translate("Search cancelled. Matches found so far are shown.");
    if (result.candidates.length === 0) {
      return translate(
        "No matches were found in current Vault paths or current local Metadata. Older history and remote-only files are not searched.",
      );
    }
    return translate("Found ${COUNT} local matches.", { COUNT: `${result.candidates.length}` });
  }

  private buttonRow(parent: HTMLElement) {
    const row = parent.createDiv({ cls: "modal-button-container" });
    row.setCssStyles({ flexWrap: "wrap" });
    return row;
  }

  private render() {
    const el = this.contentEl;
    el.empty();
    el.dataset.diagnosticPhase = this.phase;
    this.runningStatusEl = undefined;
    const busy = this.phase === "running" || this.preparingReport;

    if (this.phase !== "report") {
      if (this.phase !== "results") {
        el.createEl("p", {
          text: translate(
            "Search current Vault paths and current local Metadata only. Older history and remote-only files are not searched.",
          ),
        });
        el.createEl("p", {
          text: translate(
            "The lookup does not read file contents or contact a remote database. Follow-up reports include current conflicts and merge bases.",
          ),
        });
      }
      const form = el.createEl("form");
      form.setCssStyles({ display: "flex", flexDirection: "column", gap: "var(--size-4-2)" });
      form.createEl("label", {
        text: translate("Report path pseudonym"),
        attr: { for: "diagnostic-file-lookup-token" },
      });
      const input = form.createEl("input", {
        attr: {
          id: "diagnostic-file-lookup-token",
          type: "text",
          autocomplete: "off",
          autocapitalize: "off",
          spellcheck: "false",
        },
      });
      input.setCssStyles({ width: "100%" });
      input.value = this.token;
      input.disabled = busy;
      input.addEventListener("input", () => {
        this.token = input.value;
        if (this.phase === "results") {
          this.lookupResult = undefined;
          this.completedToken = undefined;
          this.phase = "input";
          this.actionStatus = "";
          this.render();
          const next = this.contentEl.querySelector<HTMLInputElement>("#diagnostic-file-lookup-token");
          next?.focus();
        }
      });
      const row = this.buttonRow(form);
      const find = row.createEl("button", {
        cls: "mod-cta",
        text: translate("Find file"),
        attr: { type: "submit" },
      });
      find.disabled = busy;
      if (this.phase === "running") {
        const cancel = row.createEl("button", { text: translate("Cancel"), attr: { type: "button" } });
        cancel.disabled = this.cancelling;
        cancel.addEventListener("click", () => {
          this.cancelling = true;
          cancel.disabled = true;
          this.updateRunningStatus();
          this.options.cancel();
        });
      }
      row
        .createEl("button", { text: translate("Close"), attr: { type: "button" } })
        .addEventListener("click", () => this.close());
      form.addEventListener("submit", (event) => {
        event.preventDefault();
        void this.findFiles();
      });
      if (this.phase === "input" && !Platform.isMobile) input.focus();
    } else if (this.completedToken) {
      const p = el.createEl("p");
      p.setCssStyles({ overflowWrap: "anywhere" });
      p.createSpan({ text: translate("Report path pseudonym") });
      p.appendText(": ");
      p.createEl("code", { text: this.completedToken });
    }

    if (this.phase === "input" && this.actionStatus) {
      el.createEl("p", { cls: "kagami-status-note", text: this.actionStatus, attr: { role: "status" } });
    }

    if (this.phase === "running") {
      this.runningStatusEl = el.createEl("p", {
        cls: "kagami-status-note",
        attr: { role: "status", "aria-live": "polite" },
      });
      this.updateRunningStatus();
    } else if (this.phase === "input" && this.lookupResult?.valid === false) {
      el.createEl("p", { cls: "kagami-status-note", text: this.lookupStatus(), attr: { role: "status" } });
    } else if (this.phase === "results" && this.lookupResult?.valid) {
      this.renderResults(el, this.lookupResult.candidates);
    } else if (this.phase === "report" && this.output) {
      this.renderReport(el, this.output);
    }
  }

  private updateRunningStatus() {
    this.runningStatusEl?.setText(this.lookupStatus());
  }

  private renderResults(el: HTMLElement, candidates: DiagnosticFileCandidate[]) {
    el.createEl("p", {
      cls: "kagami-status-note",
      text: this.lookupStatus(),
      attr: { role: "status", "aria-live": "polite" },
    });
    if (candidates.length > 0) {
      const list = el.createEl("ul");
      list.setCssStyles({
        display: "flex",
        flexDirection: "column",
        gap: "var(--size-4-2)",
        margin: "0",
        padding: "0",
        listStyle: "none",
        overflow: "auto",
        minHeight: "0",
      });
      for (const candidate of candidates) {
        const item = list.createEl("li", {
          attr: {
            "data-diagnostic-candidate": "true",
            "data-document-id": candidate.documentId ?? "",
            "data-source": candidate.source,
            "data-storage-exists": String(candidate.storageExists),
          },
        });
        item.setCssStyles({
          border: "1px solid var(--background-modifier-border)",
          borderRadius: "var(--radius-m)",
          padding: "var(--size-4-2)",
        });
        const details = item.createDiv();
        details.createEl("strong", { text: candidate.path }).setCssStyles({ overflowWrap: "anywhere" });
        const dl = details.createEl("dl", { cls: "kagami-meta-grid" });
        const entry = (term: string, value: string) => {
          const itemRow = dl.createDiv();
          itemRow.createEl("dt", { text: term });
          itemRow.createEl("dd", { text: value });
        };
        entry(translate("Source"), candidate.source === "metadata" ? translate("Metadata") : translate("Vault"));
        entry(translate("Metadata document ID"), candidate.documentId ?? translate("No current Metadata document"));
        entry(translate("Current Vault file"), candidate.storageExists ? translate("Present") : translate("Missing"));
        const row = this.buttonRow(item);
        const open = row.createEl("button", { text: translate("Open file"), attr: { type: "button" } });
        open.disabled = !this.options.openFile || !candidate.storageExists || this.preparingReport;
        open.addEventListener("click", () => void this.openCandidate(candidate));
        const prepare = row.createEl("button", {
          cls: "mod-cta",
          text: translate("Prepare follow-up report"),
          attr: { type: "button" },
        });
        prepare.disabled = this.preparingReport;
        prepare.addEventListener("click", () => void this.prepareReport(candidate));
      }
    }
    el.createEl("p", {
      cls: "kagami-status-note",
      text: this.preparingReport ? translate("Preparing follow-up report…") : this.actionStatus,
      attr: { role: "status" },
    });
  }

  private renderReport(el: HTMLElement, output: DatabaseDiagnosticOutput) {
    el.createEl("p", {
      text: translate("This report uses pseudonyms. Review its coverage before sharing."),
      attr: { role: "status" },
    });
    const fieldset = el.createEl("fieldset", { cls: "kagami-fieldset" });
    fieldset.createEl("legend", { text: translate("Report format") });
    const formats = fieldset.createDiv({ cls: "op-flex" });
    formats.setCssStyles({ flexWrap: "wrap", gap: "var(--size-4-2) var(--size-4-4)" });
    const textarea = el.createEl("textarea", {
      cls: "kagami-code-box",
      attr: { readonly: "", rows: "16", "aria-label": translate("Diagnostic report") },
    });
    textarea.setCssStyles({ resize: "vertical" });
    const selected = () => output.artifacts.find((artifact) => artifact.format === this.selectedFormat);
    textarea.value = selected()?.content ?? "";
    for (const artifact of output.artifacts) {
      const label = formats.createEl("label", { cls: "kagami-check-label" });
      const radio = label.createEl("input", {
        attr: { type: "radio", name: "diagnostic-file-report-format", value: artifact.format },
      });
      radio.checked = artifact.format === this.selectedFormat;
      radio.addEventListener("change", () => {
        if (!radio.checked) return;
        this.selectedFormat = artifact.format;
        textarea.value = selected()?.content ?? "";
      });
      label.createSpan({ text: artifact.format.toUpperCase() });
    }
    const status = el.createEl("p", {
      cls: "kagami-status-note",
      text: this.actionStatus,
      attr: { role: "status" },
    });
    const row = this.buttonRow(el);
    row
      .createEl("button", { text: translate("Copy report"), attr: { type: "button" } })
      .addEventListener("click", () => {
        const artifact = selected();
        if (!artifact) return;
        const owner = el.ownerDocument.defaultView;
        void (async () => {
          try {
            await owner?.navigator.clipboard.writeText(artifact.content);
            status.setText(translate("Report copied."));
          } catch {
            status.setText(translate("Copy failed. Select the report text and copy it manually."));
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
        status.setText(
          translate("Download requested. You can also copy the report if downloads are unavailable on this device."),
        );
      });
    row
      .createEl("button", { text: translate("Back to matches"), attr: { type: "button" } })
      .addEventListener("click", () => {
        this.output = undefined;
        this.phase = "results";
        this.render();
      });
    row
      .createEl("button", { text: translate("Close"), attr: { type: "button" } })
      .addEventListener("click", () => this.close());
  }

  private async findFiles() {
    if (this.phase === "running" || this.preparingReport) return;
    this.phase = "running";
    this.cancelling = false;
    this.processed = 0;
    this.lookupResult = undefined;
    this.completedToken = undefined;
    this.output = undefined;
    this.actionStatus = "";
    this.render();
    const searchedToken = this.token;
    try {
      const result = await this.options.find(searchedToken, (count) => {
        if (this.disposed) return;
        this.processed = count;
        this.updateRunningStatus();
      });
      if (this.disposed) return;
      this.lookupResult = result;
      this.completedToken = result.valid ? searchedToken : undefined;
      this.phase = result.valid ? "results" : "input";
    } catch {
      if (this.disposed) return;
      this.completedToken = undefined;
      this.phase = "input";
      this.actionStatus = translate("The local search could not finish.");
    }
    this.render();
  }

  private async openCandidate(candidate: DiagnosticFileCandidate) {
    if (!this.options.openFile || !candidate.storageExists) return;
    try {
      await this.options.openFile(candidate.path);
    } catch {
      if (this.disposed) return;
      this.actionStatus = translate("The file could not be opened.");
      this.render();
    }
  }

  private async prepareReport(candidate: DiagnosticFileCandidate) {
    const reportToken = this.completedToken;
    if (!reportToken || this.preparingReport || this.phase !== "results") return;
    this.preparingReport = true;
    this.actionStatus = "";
    this.render();
    try {
      const report = await this.options.prepareReport(candidate, reportToken);
      if (this.disposed) return;
      this.output = report;
      this.selectedFormat = report.artifacts[0]?.format ?? "";
      this.phase = "report";
    } catch {
      if (this.disposed) return;
      this.actionStatus = translate("The follow-up report could not be prepared.");
    } finally {
      this.preparingReport = false;
    }
    if (!this.disposed) this.render();
  }
}

export function openDiagnosticFileLookupModal(app: App, options: DiagnosticFileLookupDialogOptions): Promise<void> {
  return new DiagnosticFileLookupModal(app, options).openAndWait();
}
