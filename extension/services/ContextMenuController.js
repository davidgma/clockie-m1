/**
 * Copyright (C) 2026 David Ma
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Purpose: OOP controller for the optional 'Open link in new tab and go' right-click context menu item.
 * Main use cases:
 * - Serialize chrome.contextMenus create/remove updates so rapid Yes/No slider toggles never race.
 * - Validate clicked link URLs at the boundary and open them immediately focused in the source window.
 */

export const CONTEXT_MENU_ID = "open-link-new-tab-and-go";
const CONTEXT_MENU_TITLE = "Open link in new tab and go";

/**
 * Validates that a clicked context menu link URL is a syntactically valid URL.
 * @param {unknown} rawUrl
 * @returns {string | null}
 */
export function validateLinkUrl(rawUrl) {
  if (typeof rawUrl !== "string" || rawUrl.trim().length === 0) {
    return null;
  }
  try {
    const parsed = new URL(rawUrl);
    return parsed.href;
  } catch {
    return null;
  }
}

/**
 * Manages registration and click handling of the 'Open link in new tab and go' context menu item.
 */
export class ContextMenuController {
  /**
   * @param {{ chromeApi?: typeof chrome }} [options]
   */
  constructor({ chromeApi = globalThis.chrome } = {}) {
    this._chrome = chromeApi;
    this._syncQueue = Promise.resolve();
    this._disposed = false;
  }

  /**
   * Creates or removes the link context menu item in a serialized promise queue.
   * Note: Chromium places all extension context menu items in its extension section and
   * automatically renders the 16x16 / 32x32 icon declared under manifest.json `"icons"`.
   *
   * @param {boolean} enabled
   * @returns {Promise<void>}
   */
  sync(enabled) {
    if (this._disposed) {
      return Promise.resolve();
    }

    const shouldEnable = Boolean(enabled);
    this._syncQueue = this._syncQueue
      .then(
        () =>
          new Promise((resolve) => {
            this._chrome.contextMenus.removeAll(() => {
              if (this._chrome.runtime?.lastError) {
                console.warn(
                  "contextMenus.removeAll warning:",
                  this._chrome.runtime.lastError.message
                );
              }

              if (!shouldEnable) {
                resolve();
                return;
              }

              this._chrome.contextMenus.create(
                {
                  id: CONTEXT_MENU_ID,
                  title: CONTEXT_MENU_TITLE,
                  contexts: ["link"],
                },
                () => {
                  if (this._chrome.runtime?.lastError) {
                    console.warn(
                      "contextMenus.create warning:",
                      this._chrome.runtime.lastError.message
                    );
                  }
                  resolve();
                }
              );
            });
          })
      )
      .catch((error) => {
        console.error("Failed to synchronize context menu:", error);
      });

    return this._syncQueue;
  }

  /**
   * Handles clicks on the 'Open link in new tab and go' context menu item by opening the link
   * in a new tab immediately adjacent to the source tab and switching focus to it.
   *
   * @param {chrome.contextMenus.OnClickData} info
   * @param {chrome.tabs.Tab | undefined} tab
   * @returns {Promise<void>}
   */
  async handleClick(info, tab) {
    if (this._disposed || !info || info.menuItemId !== CONTEXT_MENU_ID) {
      return;
    }

    const validatedUrl = validateLinkUrl(info.linkUrl);
    if (!validatedUrl) {
      console.warn("Ignored context menu click with invalid link URL:", info.linkUrl);
      return;
    }

    /** @type {chrome.tabs.CreateProperties} */
    const createProperties = {
      url: validatedUrl,
      active: true,
    };

    if (tab && typeof tab.windowId === "number" && tab.windowId >= 0) {
      createProperties.windowId = tab.windowId;
    }
    if (tab && typeof tab.index === "number" && tab.index >= 0) {
      createProperties.index = tab.index + 1;
    }
    if (tab && typeof tab.id === "number" && tab.id >= 0) {
      createProperties.openerTabId = tab.id;
    }

    try {
      await this._chrome.tabs.create(createProperties);
    } catch (error) {
      // Fallback without window/index/opener constraints if the source tab closed or was special.
      console.warn("Contextual tab creation failed, retrying with minimal options:", error);
      try {
        await this._chrome.tabs.create({ url: validatedUrl, active: true });
      } catch (fallbackError) {
        console.error("Failed to open link in new tab:", fallbackError);
      }
    }
  }

  /**
   * Marks the controller disposed so queued future calls become no-ops.
   */
  dispose() {
    this._disposed = true;
  }
}
