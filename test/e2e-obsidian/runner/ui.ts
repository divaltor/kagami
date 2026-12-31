import { mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { withObsidianPage } from "@vrtmrz/obsidian-test-session";
import type { Locator, Page } from "playwright";

type ObsidianSettingsHost = typeof globalThis & {
  app?: {
    setting?: {
      open(): void;
      openTabById(tabId: string): void;
      close(): void;
    };
    vault?: {
      adapter?: { getBasePath?: () => string; basePath?: string };
    };
  };
};

export type KagamiSettingsNavigator = {
  dialogue: Locator;
  page: Page;
  close(): Promise<void>;
  openPage(name: string): Promise<Locator>;
  returnToCatalogue(): Promise<void>;
  isPageListed(name: string): Promise<boolean>;
};

export {
  obsidianRemoteDebuggingPort,
  preseedTrustedVaultState,
  trustVaultIfPrompted,
  withObsidianPage,
} from "@vrtmrz/obsidian-test-session";

export async function captureObsidianPage(
  port: number,
  filename: string,
  assertReady: (page: Page) => Promise<void>,
): Promise<string> {
  const outputDirectory = process.env.E2E_OBSIDIAN_DIAGNOSTICS_DIR ?? "/tmp/kagami-e2e";
  const screenshotPath = join(outputDirectory, filename);
  await mkdir(dirname(screenshotPath), { recursive: true });

  await withObsidianPage(port, async (page) => {
    try {
      await assertReady(page);
    } catch (error) {
      const failurePath = screenshotPath.replace(/\.png$/u, ".failure.png");
      await page.screenshot({ path: failurePath, fullPage: true });
      console.error(`UI failure screenshot: ${failurePath}`);
      throw error;
    }
    await page.screenshot({ path: screenshotPath, fullPage: true });
  });

  return screenshotPath;
}

/** Wait for a visible Obsidian dialogue, including one opened outside the settings window. */
export async function waitForVisibleObsidianDialogue(page: Page, text: string, timeoutMs = 10_000): Promise<Locator> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    for (const candidate of page.context().pages()) {
      const dialogue = candidate.locator(".modal-container").filter({ hasText: text }).last();
      if (await dialogue.isVisible().catch(() => false)) return dialogue;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Obsidian did not open the expected dialogue: ${text}`);
}

function pageEntry(dialogue: Locator, name: string): Locator {
  return dialogue
    .locator(".setting-item.mod-navigable")
    .filter({ has: dialogue.locator(".setting-item-name").getByText(name, { exact: true }) });
}

/**
 * Open the Kagami settings tab. Obsidian 1.13 may open settings in a separate
 * window, so the returned navigator owns the page that hosts the dialogue.
 */
export async function openKagamiSettings(page: Page, timeoutMs = 10_000): Promise<KagamiSettingsNavigator> {
  let hostPage: Page | undefined;
  for (const candidate of page.context().pages()) {
    const hasSettingsHost = await candidate
      .evaluate(() => (globalThis as ObsidianSettingsHost).app?.setting !== undefined)
      .catch(() => false);
    if (hasSettingsHost) {
      hostPage = candidate;
      break;
    }
  }
  if (hostPage === undefined) throw new Error("Obsidian settings are unavailable");

  await hostPage.evaluate(() => {
    const host = globalThis as ObsidianSettingsHost;
    const setting = host.app?.setting;
    if (setting === undefined) throw new Error("Obsidian settings are unavailable");
    setting.open();
  });

  const deadline = Date.now() + timeoutMs;
  let settingsPage: Page | undefined;
  while (Date.now() < deadline && settingsPage === undefined) {
    for (const candidate of page.context().pages()) {
      if (
        await candidate
          .locator(".modal.mod-settings:visible")
          .last()
          .isVisible()
          .catch(() => false)
      ) {
        settingsPage = candidate;
        break;
      }
    }
    if (settingsPage === undefined) await new Promise((resolve) => setTimeout(resolve, 100));
  }
  if (settingsPage === undefined) throw new Error("Obsidian did not open its settings interface");

  // WARNING: Obsidian may discard a tab selection made before the settings
  // modal has finished opening, leaving slower sessions on the About tab.
  await hostPage.evaluate(() => {
    const host = globalThis as ObsidianSettingsHost;
    const setting = host.app?.setting;
    if (setting === undefined) throw new Error("Obsidian settings are unavailable");
    setting.openTabById("kagami");
  });

  const dialogue = settingsPage.locator(".modal.mod-settings:visible").last();
  const rootEntry = pageEntry(dialogue, "Ignored files");
  await rootEntry.waitFor({ state: "visible", timeout: timeoutMs });

  const returnToCatalogue = async (): Promise<void> => {
    if (await rootEntry.isVisible()) return;
    const backButton = dialogue.locator(".setting-page-back-button:visible, .modal-setting-back-button:visible");
    await backButton.last().click({ timeout: timeoutMs });
    await rootEntry.waitFor({ state: "visible", timeout: timeoutMs });
  };

  const openPage = async (name: string): Promise<Locator> => {
    await returnToCatalogue();
    const entry = pageEntry(dialogue, name);
    await entry.waitFor({ state: "visible", timeout: timeoutMs });
    await entry.click({ timeout: timeoutMs });
    await entry.waitFor({ state: "hidden", timeout: timeoutMs });
    const content = dialogue.locator(".vertical-tab-content:visible").last();
    await content.waitFor({ state: "visible", timeout: timeoutMs });
    return content;
  };

  const isPageListed = async (name: string): Promise<boolean> => {
    await returnToCatalogue();
    return await pageEntry(dialogue, name)
      .isVisible()
      .catch(() => false);
  };

  const close = async (): Promise<void> => {
    await hostPage
      .evaluate(() => {
        const setting = (globalThis as ObsidianSettingsHost).app?.setting;
        if (setting === undefined) throw new Error("Obsidian settings are unavailable");
        setTimeout(() => setting.close(), 0);
      })
      .catch((error: unknown) => {
        if (!hostPage.isClosed() && !settingsPage.isClosed()) throw error;
      });
    await Promise.race([
      dialogue.waitFor({ state: "hidden", timeout: timeoutMs }),
      settingsPage.waitForEvent("close", { timeout: timeoutMs }),
    ]).catch((error: unknown) => {
      if (!settingsPage.isClosed()) throw error;
    });
  };

  return {
    dialogue,
    page: settingsPage,
    close,
    openPage,
    returnToCatalogue,
    isPageListed,
  };
}

/** Allow only the isolated E2E Vault path in Obsidian's external-action prompt. */
export async function allowPendingObsidianTestVaultOpenAction(
  port: number,
  expectedVaultPath: string,
  timeoutMs = 10_000,
): Promise<void> {
  await withObsidianPage(port, async (page) => {
    const context = page.context();
    const action = page.locator(".modal.mod-uri-action:visible").last();
    const visible = await action
      .waitFor({ state: "visible", timeout: Math.min(timeoutMs, 2_000) })
      .then(() => true)
      .catch(() => false);
    if (visible) {
      const actionText = await action.innerText();
      if (!actionText.includes(expectedVaultPath)) {
        throw new Error(`Refusing an unexpected Obsidian URI action: ${actionText}`);
      }
      await action.locator(".mod-checkbox").click({ timeout: timeoutMs });
      await action.getByRole("button", { name: "Continue" }).click({ timeout: timeoutMs });
      await action.waitFor({ state: "hidden", timeout: timeoutMs });
    }

    const deadline = Date.now() + timeoutMs;
    let vaultPage: Page | undefined;
    while (Date.now() < deadline && vaultPage === undefined) {
      for (const candidate of context.pages()) {
        const activePath = await candidate
          .evaluate(() => {
            const host = globalThis as ObsidianSettingsHost;
            const adapter = host.app?.vault?.adapter;
            return adapter?.getBasePath?.() ?? adapter?.basePath ?? null;
          })
          .catch(() => null);
        if (activePath === expectedVaultPath) {
          vaultPage = candidate;
          break;
        }
      }
      if (vaultPage === undefined) await new Promise((resolve) => setTimeout(resolve, 100));
    }
    if (vaultPage === undefined) {
      throw new Error(`Obsidian did not open the approved E2E Vault: ${expectedVaultPath}`);
    }
    for (const candidate of context.pages()) {
      if (candidate !== vaultPage && !candidate.isClosed()) await candidate.close();
    }
  });
}

export async function captureObsidianElement(
  port: number,
  filename: string,
  resolveElement: (page: Page) => Locator | Promise<Locator>,
  timeoutMs = 10_000,
): Promise<string> {
  const outputDirectory = process.env.E2E_OBSIDIAN_DIAGNOSTICS_DIR ?? "/tmp/kagami-e2e";
  const screenshotPath = join(outputDirectory, filename);
  await mkdir(dirname(screenshotPath), { recursive: true });

  await withObsidianPage(port, async (page) => {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const element = await resolveElement(page);
        await element.waitFor({ state: "visible", timeout: timeoutMs });
        await element.screenshot({
          path: screenshotPath,
          animations: "disabled",
          style: ".notice-container { visibility: hidden !important; }",
        });
        return;
      } catch (error) {
        const detachedDuringCapture = error instanceof Error && error.message.includes("not attached to the DOM");
        if (detachedDuringCapture && attempt < 2) {
          await page.waitForTimeout(50);
          continue;
        }
        const failurePath = screenshotPath.replace(/\.png$/u, ".failure.png");
        await page.screenshot({ path: failurePath, fullPage: true });
        console.error(`UI element failure screenshot: ${failurePath}`);
        throw error;
      }
    }
  });

  return screenshotPath;
}
