import type { WorkspaceLeaf } from "@/deps.ts";
import { ItemView, diff_match_patch } from "@/deps.ts";
import type ObsidianLiveSyncPlugin from "@/main.ts";
import type { AnyEntry, FilePathWithPrefix } from "@vrtmrz/livesync-commonlib/compat/common/types";
import { getDocData, isAnyNote, isDocContentSame, readAsBlob } from "@vrtmrz/livesync-commonlib/compat/common/utils";
import { isPlainText, stripAllPrefixes } from "@vrtmrz/livesync-commonlib/compat/string-and-binary/path";
import { EVENT_REQUEST_SHOW_HISTORY } from "@/modules/features/document-history/events";
import { $msg as translateMessage } from "@/common/translation";

export const VIEW_TYPE_GLOBAL_HISTORY = "global-history";

const DAY = 3600 * 1000 * 24;
const DIFF_DELETE = -1;
const DIFF_INSERT = 1;

type HistoryData = {
  id: string;
  rev?: string;
  path: string;
  dirname: string;
  filename: string;
  mtime: number;
  mtimeDisp: string;
  isDeleted: boolean;
  changes: string;
  chunks: string;
  isPlain: boolean;
};

type HistoryOptions = {
  from: number;
  to: number;
  showDiffInfo: boolean;
  showChunkCorrected: boolean;
  checkStorageDiff: boolean;
};

export class GlobalHistoryView extends ItemView {
  plugin: ObsidianLiveSyncPlugin;
  override icon = "clock";
  title: string = "";
  override navigation = true;

  private readonly timezoneOffset = new Date().getTimezoneOffset();
  private options: HistoryOptions = {
    from: Date.now() - DAY * 7,
    to: Date.now() + DAY * 2,
    showDiffInfo: false,
    showChunkCorrected: false,
    checkStorageDiff: false,
  };
  private history: HistoryData[] = [];
  private loading = false;
  private generation = 0;
  private closed = false;

  override getIcon(): string {
    return "clock";
  }

  constructor(leaf: WorkspaceLeaf, plugin: ObsidianLiveSyncPlugin) {
    super(leaf);
    this.plugin = plugin;
  }

  getViewType() {
    return VIEW_TYPE_GLOBAL_HISTORY;
  }

  getDisplayText() {
    return "Vault history";
  }

  override async onOpen() {
    await super.onOpen();
    this.closed = false;
    await this.refresh();
  }

  override async onClose() {
    await super.onClose();
    this.closed = true;
    this.generation++;
    this.contentEl.empty();
  }

  private get core() {
    return this.plugin.core;
  }

  private toDateInput(epoch: number) {
    return new Date(epoch - this.timezoneOffset).toISOString().split("T")[0];
  }

  private fromDateInput(value: string) {
    return new Date(value).getTime() + this.timezoneOffset;
  }

  private async refresh() {
    const generation = ++this.generation;
    this.loading = true;
    this.render();
    try {
      const history = await this.fetchChanges({ ...this.options });
      if (generation !== this.generation) return;
      this.history = history;
    } finally {
      if (generation === this.generation && !this.closed) {
        this.loading = false;
        this.render();
      }
    }
  }

  private update(patch: Partial<HistoryOptions>) {
    this.options = { ...this.options, ...patch };
    void this.refresh();
  }

  private render() {
    const root = this.contentEl;
    root.empty();
    const wrapper = root.createDiv({ cls: "globalhistory" });
    wrapper.createEl("h1", { text: translateMessage("Vault history") });
    const control = wrapper.createDiv({ cls: "control" });
    const opts = this.options;

    const dateRow = (id: string, label: string, epoch: number, onChange: (value: string) => void) => {
      const row = control.createDiv({ cls: "kagami-inline-field" });
      row.createEl("label", { text: label, attr: { for: id } });
      const input = row.createEl("input", { attr: { id, type: "date" } });
      input.value = this.toDateInput(epoch);
      input.disabled = this.loading;
      input.addEventListener("change", () => onChange(input.value));
    };
    dateRow("kagami-history-from", translateMessage("From:"), opts.from, (v) =>
      this.update({ from: this.fromDateInput(v) }),
    );
    dateRow("kagami-history-to", translateMessage("To:"), opts.to, (v) => this.update({ to: this.fromDateInput(v) }));

    const infoRow = control.createDiv({ cls: "kagami-inline-field" });
    infoRow.setCssStyles({ flexWrap: "wrap" });
    infoRow.createEl("label", { text: translateMessage("Info:") });
    const toggle = (text: string, key: "showDiffInfo" | "showChunkCorrected" | "checkStorageDiff") => {
      const label = infoRow.createEl("label", { cls: "kagami-check-label" });
      const input = label.createEl("input", { attr: { type: "checkbox" } });
      input.checked = opts[key];
      input.disabled = this.loading;
      input.addEventListener("change", () => this.update({ [key]: input.checked }));
      label.createSpan({ text });
    };
    toggle(translateMessage("Diff"), "showDiffInfo");
    toggle(translateMessage("Chunks"), "showChunkCorrected");
    toggle(translateMessage("File integrity"), "checkStorageDiff");

    if (this.loading) {
      wrapper.createDiv({
        cls: "kagami-status-note",
        text: translateMessage("Gathering information...").replace(/\.\.\.$/u, "…"),
      });
    }

    const table = wrapper.createEl("table", { cls: "kagami-table" });
    const head = table.createEl("thead").createEl("tr");
    for (const title of [
      translateMessage("Date"),
      translateMessage("Path"),
      translateMessage("Rev"),
      translateMessage("Stat"),
    ])
      head.createEl("th", { text: title });
    if (opts.showChunkCorrected) head.createEl("th", { text: translateMessage("Chunks") });

    const tbody = table.createEl("tbody");
    const colCount = opts.showChunkCorrected ? "5" : "4";
    const moreRow = (onClick: () => void) => {
      const cell = tbody.createEl("tr").createEl("td", { cls: "more", attr: { colspan: colCount } });
      if (this.loading) return;
      const button = cell.createEl("button", { text: translateMessage("+1 week"), attr: { type: "button" } });
      button.addEventListener("click", onClick);
    };
    moreRow(() => this.update({ to: opts.to + DAY * 7 }));

    if (this.history.length === 0 && !this.loading) {
      const emptyCell = tbody.createEl("tr").createEl("td", { attr: { colspan: colCount } });
      emptyCell.createDiv({ cls: "kagami-empty-state", text: "No history entries in this date range." });
    }

    for (const entry of this.history) {
      const row = tbody.createEl("tr");
      row.createEl("td", { cls: "mtime kagami-num", text: entry.mtimeDisp });
      const names = row.createEl("td", { cls: "path" }).createDiv({ cls: "filenames" });
      names.createSpan({ cls: "path", text: `/${entry.dirname.split("/").join("\u200b/")}` });
      const filename = names.createSpan({ cls: "filename" });
      if (entry.isDeleted) {
        filename.createEl("del", { text: entry.filename });
      } else {
        const link = filename.createEl("a", { text: entry.filename, attr: { href: "#" } });
        link.addEventListener("click", (evt) => {
          evt.preventDefault();
          void this.app.workspace.openLinkText(entry.path, entry.path);
        });
      }
      const rev = row
        .createEl("td", { cls: "kagami-num" })
        .createSpan({ cls: "rev", attr: { title: entry.rev ?? "" } });
      if (entry.isPlain) {
        const link = rev.createEl("a", { text: entry.rev ?? "", attr: { href: "#" } });
        link.addEventListener("click", (evt) => {
          evt.preventDefault();
          this.core.services.context.events.emitEvent(EVENT_REQUEST_SHOW_HISTORY, {
            file: entry.path as FilePathWithPrefix,
            initialRevision: entry.rev || "",
          });
        });
      } else {
        rev.setText(entry.rev ?? "");
      }
      row.createEl("td", { text: entry.changes });
      if (opts.showChunkCorrected) row.createEl("td", { cls: "kagami-num", text: entry.chunks });
    }

    moreRow(() => this.update({ from: opts.from - DAY * 7 }));
  }

  private async fetchChanges(opts: HistoryOptions): Promise<HistoryData[]> {
    const core = this.core;
    const db = core.localDatabase;
    const getPath = (entry: AnyEntry): FilePathWithPrefix => core.services.path.getPath(entry);
    const result: HistoryData[] = [];
    for await (const docA of db.findAllNormalDocs()) {
      if (docA.mtime < opts.from) continue;
      if (!isAnyNote(docA)) continue;
      const path = getPath(docA as AnyEntry);
      const isPlain = isPlainText(docA.path);
      const revs = await db.getRaw(docA._id, { revs_info: true });
      let previous: string | undefined = undefined;
      for (const revInfo of (revs._revs_info ?? []).reverse()) {
        if (revInfo.status !== "available") continue;
        const doc =
          (!isPlain && opts.showDiffInfo) || (opts.checkStorageDiff && revInfo.rev === docA._rev)
            ? await db.getDBEntry(path, { rev: revInfo.rev }, false, false, true)
            : await db.getDBEntryMeta(path, { rev: revInfo.rev }, true);
        if (doc === false) continue;
        const mtime = "mtime" in doc ? doc.mtime : 0;
        if (opts.from > mtime || opts.to < mtime) continue;

        const details: string[] = [];
        if (opts.showDiffInfo && !isPlain) {
          const data = getDocData(doc.data);
          if (previous === undefined) previous = data;
          if (previous !== data) {
            const dmp = new diff_match_patch();
            const diff = dmp.diff_main(previous, data);
            dmp.diff_cleanupSemantic(diff);
            previous = data;
            const counts: Record<number, number> = {};
            for (const [op, text] of diff) counts[op] = (counts[op] ?? 0) + text.length;
            details.push(`-${counts[DIFF_DELETE] ?? 0}, +${counts[DIFF_INSERT] ?? 0}`);
          }
        }
        const isDeleted = doc._deleted || ("deleted" in doc && doc.deleted) || false;
        if (isDeleted) details.push("Deleted");
        if (revInfo.rev === docA._rev && opts.checkStorageDiff) {
          const storagePath = stripAllPrefixes(getPath(docA));
          if (await core.storageAccess.isExistsIncludeHidden(storagePath)) {
            const data = await core.storageAccess.readHiddenFileBinary(storagePath);
            details.push((await isDocContentSame(data, readAsBlob(doc))) ? "Matches vault" : "Differs from vault");
          }
        }
        const diffDetail = details.join(" · ");
        const docPath = getPath(doc as AnyEntry);
        const [filename, ...pathItems] = docPath.split("/").reverse();

        let chunksStatus = "";
        if (opts.showChunkCorrected) {
          const chunks: string[] = "children" in doc && Array.isArray(doc.children) ? doc.children : [];
          const loadedChunks = await db.allDocsRaw({ keys: [...chunks] });
          const totalCount = loadedChunks.rows.length;
          const errorCount = loadedChunks.rows.filter((e) => "error" in e).length;
          const chunkWord = totalCount === 1 ? "chunk" : "chunks";
          chunksStatus =
            errorCount === 0 ? `${totalCount} ${chunkWord}` : `${errorCount} missing / ${totalCount} ${chunkWord}`;
        }

        result.push({
          id: doc._id,
          rev: doc._rev,
          path: docPath,
          dirname: pathItems.reverse().join("/"),
          filename,
          mtime,
          mtimeDisp: new Date(mtime).toLocaleString(),
          isDeleted: !!isDeleted,
          changes: diffDetail,
          chunks: chunksStatus,
          isPlain,
        });
      }
    }
    return result.sort((a, b) => b.mtime - a.mtime);
  }
}
