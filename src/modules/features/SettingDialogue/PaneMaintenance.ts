import { EVENT_REQUEST_PERFORM_GC_V3, eventHub } from "@/common/events.ts";
import { $msg } from "@/common/translation";
import { discardSettingsAndLocalDatabase } from "@/serviceFeatures/setupObsidian/settingsReset.ts";
import { LOG_LEVEL_NOTICE, Logger } from "@vrtmrz/livesync-commonlib/compat/common/logger";
import { FlagFilesHumanReadable, FlagFilesOriginal } from "@vrtmrz/livesync-commonlib/compat/common/types";
import { fireAndForget } from "@vrtmrz/livesync-commonlib/compat/common/utils";
import { LiveSyncCouchDBReplicator } from "@vrtmrz/livesync-commonlib/compat/replication/couchdb/LiveSyncReplicator";
import { LiveSyncSetting as Setting } from "./LiveSyncSetting.ts";
import type { ObsidianLiveSyncSettingTab } from "./ObsidianLiveSyncSettingTab";
import { enableOnly, visibleOnly, type PageFunctions } from "./SettingPane";
import { setButtonDestructiveState } from "./settingComponentStyles.ts";
export function paneMaintenance(
    this: ObsidianLiveSyncSettingTab,
    paneEl: HTMLElement,
    { addPanel }: PageFunctions
): void {
    const isRemoteLockedAndDeviceNotAccepted = () => !!this.core?.replicator?.remoteLockedAndDeviceNotAccepted;
    const isRemoteLocked = () => !!this.core?.replicator?.remoteLocked;
    // if (this.plugin?.replicator?.remoteLockedAndDeviceNotAccepted) {
    this.createEl(
        paneEl,
        "div",
        {
            text: $msg(
                "The remote database is locked for synchronisation to prevent vault corruption because this device is not marked as 'resolved'. Please back up your vault, reset the local database, and select 'Mark this device as resolved'. This warning will persist until replication confirms the device is resolved."
            ),
            cls: "op-warn",
        },
        (c) => {
            this.createEl(
                c,
                "button",
                {
                    text: $msg("I have made a backup, mark this device as resolved"),
                    cls: "mod-warning",
                },
                (e) => {
                    e.addEventListener("click", () => {
                        fireAndForget(async () => {
                            await this.services.replication.markResolved();
                            this.requestPageRefresh();
                        });
                    });
                }
            );
        },
        visibleOnly(isRemoteLockedAndDeviceNotAccepted)
    );
    this.createEl(
        paneEl,
        "div",
        {
            text: $msg(
                "To prevent unwanted vault corruption, the remote database has been locked for synchronisation. (This device is marked as 'resolved'.) When all your devices are marked as 'resolved', unlock the database. This warning will continue to appear until replication confirms the device is resolved."
            ),
            cls: "op-warn",
        },
        (c) =>
            this.createEl(
                c,
                "button",
                {
                    text: $msg("I am ready, unlock the database"),
                    cls: "mod-warning",
                },
                (e) => {
                    e.addEventListener("click", () => {
                        fireAndForget(async () => {
                            await this.services.replication.markUnlocked();
                            this.requestPageRefresh();
                        });
                    });
                }
            ),
        visibleOnly(isRemoteLocked)
    );

    void addPanel(paneEl, $msg("Scram!")).then((paneEl) => {
        new Setting(paneEl)
            .setName($msg("Lock Server"))
            .setDesc($msg("Lock the remote server to prevent synchronization with other devices."))
            .addButton((button) =>
                setButtonDestructiveState(button)
                    .setButtonText($msg("Lock"))
                    .setDisabled(false)
                    .onClick(async () => {
                        await this.services.replication.markLocked();
                    })
            )
            .addOnUpdate(this.onlyOnCouchDB);

        new Setting(paneEl)
            .setName($msg("Emergency restart"))
            .setDesc($msg("Disables all synchronization and restart."))
            .addButton((button) =>
                setButtonDestructiveState(button)
                    .setButtonText($msg("Flag and restart"))
                    .setDisabled(false)
                    .onClick(async () => {
                        await this.core.storageAccess.writeFileAuto(FlagFilesOriginal.SUSPEND_ALL, "");
                        this.services.appLifecycle.performRestart();
                    })
            );
    });

    void addPanel(paneEl, $msg("Reset Synchronisation information")).then((paneEl) => {
        new Setting(paneEl)
            .setName($msg("Reset Synchronisation on This Device"))
            .setDesc($msg("Restore or reconstruct local database from remote."))
            .addButton((button) =>
                button
                    .setButtonText($msg("Schedule and Restart"))
                    .setCta()
                    .setDisabled(false)
                    .onClick(async () => {
                        await this.core.storageAccess.writeFileAuto(FlagFilesHumanReadable.FETCH_ALL, "");
                        this.services.appLifecycle.performRestart();
                    })
            );
        new Setting(paneEl)
            .setName($msg("Overwrite Server Data with This Device's Files"))
            .setDesc($msg("Rebuild local and remote database with local files."))
            .addButton((button) =>
                button
                    .setButtonText($msg("Schedule and Restart"))
                    .setCta()
                    .setDisabled(false)
                    .onClick(async () => {
                        await this.core.storageAccess.writeFileAuto(FlagFilesHumanReadable.REBUILD_ALL, "");
                        this.services.appLifecycle.performRestart();
                    })
            );
    });

    void addPanel(paneEl, $msg("Syncing"), () => {}, this.onlyOnCouchDB).then((paneEl) => {

        new Setting(paneEl)
            .setName($msg("Resend"))
            .setDesc($msg("Resend all chunks to the remote."))
            .addButton((button) =>
                setButtonDestructiveState(button)
                    .setButtonText($msg("Send chunks"))
                    .setDisabled(false)
                    .onClick(async () => {
                        if (this.core.replicator instanceof LiveSyncCouchDBReplicator) {
                            await this.core.replicator.sendChunks(this.core.settings, undefined, true, 0);
                        }
                    })
            )
            .addOnUpdate(this.onlyOnCouchDB);
    });
    void addPanel(paneEl, $msg("Garbage Collection V3 (Beta)"), (e) => e, this.onlyOnCouchDB).then((paneEl) => {
        new Setting(paneEl)
            .setName($msg("Perform Garbage Collection"))
            .setDesc($msg("Perform Garbage Collection to remove unused chunks and reduce database size."))
            .addButton((button) =>
                button
                    .setButtonText($msg("Perform Garbage Collection"))
                    .setDisabled(false)
                    .onClick(() => {
                        this.closeSetting();
                        eventHub.emitEvent(EVENT_REQUEST_PERFORM_GC_V3);
                    })
            );
    });
    void addPanel(paneEl, $msg("Rebuilding Operations (Remote Only)"), () => {}, this.onlyOnCouchDB).then(
        (paneEl) => {
            new Setting(paneEl)
                .setName($msg("Perform cleanup"))
                .setDesc(
                    $msg(
                        "Reduces storage space by discarding all non-latest revisions. This requires the same amount of free space on the remote server and the local client."
                    )
                )
                .addButton((button) =>
                    button
                        .setButtonText($msg("Perform"))
                        .setDisabled(false)
                        .onClick(async () => {
                            const replicator = this.core.replicator as LiveSyncCouchDBReplicator;
                            Logger(`Cleanup has been began`, LOG_LEVEL_NOTICE, "compaction");
                            if (await replicator.compactRemote(this.editingSettings)) {
                                Logger(`Cleanup has been completed!`, LOG_LEVEL_NOTICE, "compaction");
                            } else {
                                Logger(`Cleanup has been failed!`, LOG_LEVEL_NOTICE, "compaction");
                            }
                        })
                )
                .addOnUpdate(this.onlyOnCouchDB);

            new Setting(paneEl)
                .setName($msg("Overwrite remote"))
                .setDesc($msg("Overwrite remote with local DB and passphrase."))
                .addButton((button) =>
                    setButtonDestructiveState(button)
                        .setButtonText($msg("Send"))
                        .setDisabled(false)
                        .onClick(async () => {
                            await this.rebuildDB("remoteOnly");
                        })
                );
        }
    );

    void addPanel(paneEl, $msg("Reset")).then((paneEl) => {
        const { appLifecycle, database, setting, UI } = this.services;
        const canReset = () => database.isDatabaseReady();
        const resetIncomplete = $msg("The local database reset did not complete.");
        this.createEl(
            paneEl,
            "p",
            { text: $msg("Both reset actions require an open local database.") },
            undefined,
            visibleOnly(() => !canReset())
        );
        new Setting(paneEl)
            .setName($msg("obsidianLiveSyncSettingTab.nameDiscardSettings"))
            .addButton((button) => {
                setButtonDestructiveState(button)
                    .setButtonText($msg("obsidianLiveSyncSettingTab.btnDiscard"))
                    .onClick(async () => {
                        if (!canReset()) return;
                        const answer = await UI.confirm.askYesNoDialog(
                            [
                                $msg("obsidianLiveSyncSettingTab.msgDiscardConfirmation"),
                                $msg("Unsaved changes to settings will be discarded."),
                                $msg(
                                    "Your Vault files and the remote database will be kept. Obsidian will restart after the reset."
                                ),
                            ].join("\n\n"),
                            { defaultOption: "No" }
                        );
                        if (answer !== "yes") return;

                        // Do not save pending edits or run the individual settings' save handlers.
                        this.resetEditingSettings();
                        await discardSettingsAndLocalDatabase({
                            services: { appLifecycle, database, setting, UI },
                            serviceModules: {},
                        });
                    });
            })
            .addOnUpdate(visibleOnly(() => this.isConfiguredAs("isConfigured", true)))
            .addOnUpdate(enableOnly(canReset));

        new Setting(paneEl)
            .setName($msg("Delete local database to reset or uninstall Self-hosted LiveSync"))
            .setDesc(
                $msg(
                    "This leaves your Vault files and settings in place. If you see a database mismatch warning after restarting Obsidian, synchronisation stays paused."
                )
            )
            .addButton((button) =>
                setButtonDestructiveState(button)
                    .setButtonText($msg("Delete"))
                    .onClick(async () => {
                        if (!canReset()) return;
                        appLifecycle.resetIsReady();
                        let completed = false;
                        try {
                            completed = await database.resetDatabase({ cancelPendingUse: true });
                        } finally {
                            if (!completed) {
                                Logger(resetIncomplete, LOG_LEVEL_NOTICE);
                            }
                        }
                    })
            )
            .addOnUpdate(enableOnly(canReset));
    });
}
