import type { FilePath } from "@vrtmrz/livesync-commonlib/compat/common/types";
import { normalizePath as normalizePath_ } from "obsidian";

export {
  addIcon,
  App,
  ConfirmationModal,
  debounce,
  Editor,
  FuzzySuggestModal,
  MarkdownRenderer,
  MarkdownView,
  Modal,
  Notice,
  Platform,
  Plugin,
  PluginSettingTab,
  requestUrl,
  sanitizeHTMLToDom,
  Setting,
  SettingGroup,
  SettingPage,
  stringifyYaml,
  TAbstractFile,
  TextAreaComponent,
  TFile,
  TFolder,
  parseYaml,
  ItemView,
  WorkspaceLeaf,
  Menu,
  request,
  setIcon,
  ButtonComponent,
  TextComponent,
  ToggleComponent,
  DropdownComponent,
  Component,
} from "obsidian";
export type {
  DataWriteOptions,
  PluginManifest,
  RequestUrlParam,
  RequestUrlResponse,
  MarkdownFileInfo,
  ListedFiles,
  ValueComponent,
  Stat,
  Command,
  ViewCreator,
} from "obsidian";

const normalizePath = normalizePath_ as <T extends string | FilePath>(from: T) => T;
export { normalizePath };
export { type Diff, DIFF_DELETE, DIFF_EQUAL, DIFF_INSERT, diff_match_patch } from "diff-match-patch";
