import { App, Modal, type Diff, DIFF_DELETE, DIFF_INSERT, diff_match_patch } from "@/deps.ts";
import { type FilePath } from "@vrtmrz/livesync-commonlib/compat/common/types";
import { isObjectDifferent, mergeObject, waitForSignal } from "@vrtmrz/livesync-commonlib/compat/common/utils";
import { $msg as translateMessage } from "@/common/translation";
import { readHiddenFileContentAsString, type HiddenFileRevision } from "./hiddenFileContent";

type JSONData = Record<string | number | symbol, unknown> | [unknown];
type SelectMode = "" | "A" | "B" | "AB" | "BA";

function parseJson(json: string | false): JSONData | false {
  if (json === false) return false;
  try {
    return JSON.parse(json) as JSONData;
  } catch {
    return false;
  }
}

function revStringToRevNumber(rev?: string) {
  if (!rev) return "";
  return rev.split("-")[0];
}

function getJsonDiff(a: object, b: object): Diff[] {
  const dmp = new diff_match_patch();
  const map = dmp.diff_linesToChars_(JSON.stringify(a, null, 2), JSON.stringify(b, null, 2));
  const diffs = dmp.diff_main(map.chars1, map.chars2, false);
  dmp.diff_charsToLines_(diffs, map.lineArray);
  return diffs;
}

export class JsonResolveModal extends Modal {
  filename: FilePath;
  callback?: (keepRev?: string, mergedStr?: string) => Promise<void>;
  docs: HiddenFileRevision[];
  nameA: string;
  nameB: string;
  defaultSelect: string;
  keepOrder: boolean;
  hideLocal: boolean;
  title: string = "Conflicted Setting";

  constructor(
    app: App,
    filename: FilePath,
    docs: HiddenFileRevision[],
    callback: (keepRev?: string, mergedStr?: string) => Promise<void>,
    nameA?: string,
    nameB?: string,
    defaultSelect?: string,
    keepOrder?: boolean,
    hideLocal?: boolean,
    title: string = "Conflicted Setting",
  ) {
    super(app);
    this.callback = callback;
    this.filename = filename;
    this.docs = docs;
    this.nameA = nameA || "";
    this.nameB = nameB || "";
    this.keepOrder = keepOrder || false;
    this.defaultSelect = defaultSelect || "";
    this.title = title;
    this.hideLocal = hideLocal ?? false;
    void waitForSignal(`cancel-internal-conflict:${filename}`).then(() => this.close());
  }

  async UICallback(keepRev?: string, mergedStr?: string) {
    const callback = this.callback;
    this.callback = undefined;
    if (callback) {
      await callback(keepRev, mergedStr);
    }
    this.close();
  }

  override onOpen() {
    const { contentEl } = this;
    this.titleEl.setText(this.title);
    contentEl.empty();
    contentEl.createEl("h2", { text: this.filename });

    // The merge pane compares two revisions, so guard against incomplete input before reading docs[1].
    const docs = this.docs;
    if (!docs || docs.length < 2) {
      contentEl.createDiv({ cls: "message", text: translateMessage("Just for a minute, please!") });
      const buttons = contentEl.createDiv({ cls: "buttons" });
      buttons
        .createEl("button", { text: translateMessage("Dismiss") })
        .addEventListener("click", () => void this.UICallback(undefined, undefined));
      return;
    }
    const [docA, docB] = this.keepOrder || docs[0].mtime < docs[1].mtime ? [docs[0], docs[1]] : [docs[1], docs[0]];
    const docAContent = readHiddenFileContentAsString(docA);
    const docBContent = readHiddenFileContentAsString(docB);
    const objA = parseJson(docAContent) || {};
    const objB = parseJson(docBContent) || {};
    const objAB = mergeObject(objA, objB) as JSONData;
    const objBAw = mergeObject(objB, objA) as JSONData;
    const objBA = isObjectDifferent(objBAw, objAB) ? objBAw : false;
    const mergedObjs: Record<SelectMode, JSONData | false> = { "": false, A: objA, B: objB, AB: objAB, BA: objBA };
    const nameA = this.nameA || "A";
    const nameB = this.nameB || "B";
    const modes: [SelectMode, string][] = [];
    if (!this.hideLocal) {
      modes.push(["", translateMessage("Not now")]);
      modes.push(["A", nameA]);
    }
    modes.push(["B", nameB], ["AB", `${nameA} + ${nameB}`], ["BA", `${nameB} + ${nameA}`]);

    let mode = this.defaultSelect as SelectMode;
    const optionsEl = contentEl.createDiv({ cls: "options" });
    const previewEl = contentEl.createDiv();
    const labels: [SelectMode, HTMLLabelElement][] = [];
    const renderPreview = () => {
      previewEl.empty();
      for (const [m, label] of labels) label.toggleClass("selected", m === mode);
      const selectedObj = mode in mergedObjs ? mergedObjs[mode] : {};
      if (selectedObj === false) {
        previewEl.setText(translateMessage("NO PREVIEW"));
        return;
      }
      const source = previewEl.createDiv({ cls: "op-scrollable json-source ls-dialog" });
      source.setCssStyles({ whiteSpace: "pre", overflow: "auto" });
      for (const [op, text] of getJsonDiff(objA, selectedObj)) {
        source.createSpan({
          cls: op == DIFF_DELETE ? "deleted" : op == DIFF_INSERT ? "added" : "normal",
          text,
        });
      }
    };
    for (const [m, caption] of modes) {
      if (m !== "" && mergedObjs[m] === false) continue;
      const label = optionsEl.createEl("label", { cls: "sls-setting-label" });
      const radio = label.createEl("input", {
        cls: "sls-setting-tab",
        attr: { type: "radio", name: "disp", value: m },
      });
      radio.checked = m === mode;
      radio.addEventListener("change", () => {
        if (!radio.checked) return;
        mode = m;
        renderPreview();
      });
      label.createDiv({ cls: "sls-setting-menu-btn", text: caption });
      labels.push([m, label]);
    }
    renderPreview();

    const sameDoc = docA._id == docB._id;
    const tbody = contentEl.createDiv({ cls: "infos" }).createEl("table").createEl("tbody");
    for (const [name, doc, content] of [
      [this.nameA, docA, docAContent],
      [this.nameB, docB, docBContent],
    ] as const) {
      const row = tbody.createEl("tr");
      row.createEl("th", { text: name });
      row.createEl("td", {
        text: `${sameDoc ? `Rev:${revStringToRevNumber(doc._rev)} ` : ""}${new Date(doc.mtime).toLocaleString()}`,
      });
      row.createEl("td", { text: `${content.length} letters` });
    }

    const buttons = contentEl.createDiv({ cls: "buttons" });
    if (this.hideLocal) {
      buttons
        .createEl("button", { text: translateMessage("Cancel") })
        .addEventListener("click", () => void this.UICallback(undefined, undefined));
    }
    buttons.createEl("button", { cls: "mod-cta", text: translateMessage("Apply") }).addEventListener("click", () => {
      if (sameDoc) {
        if (mode == "A") return void this.UICallback(docA._rev!, undefined);
        if (mode == "B") return void this.UICallback(docB._rev!, undefined);
      } else {
        if (mode == "A") return void this.UICallback(undefined, docAContent);
        if (mode == "B") return void this.UICallback(undefined, docBContent);
      }
      if (mode == "BA") return void this.UICallback(undefined, JSON.stringify(objBA, null, 2));
      if (mode == "AB") return void this.UICallback(undefined, JSON.stringify(objAB, null, 2));
      void this.UICallback(undefined, undefined);
    });
  }

  override onClose() {
    this.contentEl.empty();
    const callback = this.callback;
    this.callback = undefined;
    if (callback) {
      void callback(undefined);
    }
  }
}
