/**
 * Copyright (C) 2026 David Ma
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Clockie m1 + Tab Focus Extender — Manifest V3 Background Entry Point & Composition Root
 *
 * Main project use cases:
 * - Display the tens digit (0-5) of the current minute as a crisp, recolourable SVG toolbar icon
 *   with a live minute-and-digit hover tooltip, synchronized on a drift-corrected 1-minute alarm.
 * - Provide a popup/options page for live SVG fill-colour customization (colour picker, hex input,
 *   Red/Blue/Green presets) and toggling the optional link context menu.
 * - Offer an optional 'Open link in new tab and go' right-click link context menu item that opens
 *   clicked links immediately focused in a new adjacent tab within the source window.
 *
 * Core technologies & official documentation:
 * - Chrome Extensions Manifest V3: https://developer.chrome.com/docs/extensions/develop/migrate/what-is-mv3
 * - MV3 Service Workers & ES Modules: https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/basics#es-modules
 * - chrome.action API: https://developer.chrome.com/docs/extensions/reference/api/action
 * - chrome.alarms API: https://developer.chrome.com/docs/extensions/reference/api/alarms
 * - chrome.contextMenus API: https://developer.chrome.com/docs/extensions/reference/api/contextMenus
 * - chrome.offscreen API: https://developer.chrome.com/docs/extensions/reference/api/offscreen
 * - chrome.runtime API: https://developer.chrome.com/docs/extensions/reference/api/runtime
 * - chrome.storage API: https://developer.chrome.com/docs/extensions/reference/api/storage
 * - chrome.tabs API: https://developer.chrome.com/docs/extensions/reference/api/tabs
 * - SVG DOMParser / Canvas 2D API (MDN): https://developer.mozilla.org/en-US/docs/Web/API/Canvas_API
 */

import { MessageBus } from "./infrastructure/MessageBus.js";
import { OffscreenManager } from "./infrastructure/OffscreenManager.js";
import { PreferencesStore } from "./infrastructure/PreferencesStore.js";
import { ClockIconController } from "./services/ClockIconController.js";
import { ContextMenuController } from "./services/ContextMenuController.js";
import { ASSET_BASE_PATH } from "./shared.js";

/**
 * Composition root that wires all background OOP infrastructure adapters and service controllers.
 * Accepting optional overrides keeps the background graph testable outside Chrome.
 *
 * @param {{
 *   chromeApi?: typeof chrome,
 *   fetchFn?: typeof fetch,
 *   svgBasePath?: string,
 * }} [options]
 */
export function createBackgroundServices({
  chromeApi = globalThis.chrome,
  fetchFn = globalThis.fetch?.bind(globalThis),
  svgBasePath = ASSET_BASE_PATH,
} = {}) {
  const messageBus = new MessageBus(chromeApi);
  const preferencesStore = new PreferencesStore(chromeApi);
  const offscreenManager = new OffscreenManager({ messageBus, chromeApi });
  const clockIconController = new ClockIconController({
    preferencesStore,
    offscreenManager,
    messageBus,
    chromeApi,
    fetchFn,
    svgBasePath,
  });
  const contextMenuController = new ContextMenuController({ chromeApi });

  /**
   * Hydrates/ensures default preferences and synchronizes the menu, minute alarm, and toolbar icon.
   */
  async function initializeExtension() {
    try {
      const preferences = await preferencesStore.ensureDefaults();
      await Promise.all([
        contextMenuController.sync(preferences.contextMenuEnabled),
        clockIconController.scheduleMinuteAlarm(),
        clockIconController.updateIcon(preferences.iconColor),
      ]);
    } catch (error) {
      console.error("Failed to initialize Clockie m1 + Tab Focus Extender:", error);
    }
  }

  /**
   * Tears down all background listeners and timers in reverse dependency order.
   */
  function dispose() {
    clockIconController.dispose();
    contextMenuController.dispose();
    offscreenManager.dispose();
    preferencesStore.dispose();
    messageBus.dispose();
  }

  return {
    messageBus,
    preferencesStore,
    offscreenManager,
    clockIconController,
    contextMenuController,
    initializeExtension,
    dispose,
  };
}

// Register MV3 service worker listeners synchronously at top-level evaluation as required by Chrome.
if (globalThis.chrome?.runtime?.onInstalled) {
  console.log("Starting Clockie m1 + Tab Focus Extender service worker...");

  const services = createBackgroundServices();
  const {
    preferencesStore,
    clockIconController,
    contextMenuController,
    initializeExtension,
  } = services;

  chrome.runtime.onInstalled.addListener(() => {
    void initializeExtension();
  });

  chrome.runtime.onStartup.addListener(() => {
    void initializeExtension();
  });

  chrome.alarms.onAlarm.addListener((alarm) => {
    clockIconController.handleAlarm(alarm);
  });

  chrome.contextMenus.onClicked.addListener((info, tab) => {
    void contextMenuController.handleClick(info, tab);
  });

  preferencesStore.subscribe((changes) => {
    if (typeof changes.contextMenuEnabled === "boolean") {
      void contextMenuController.sync(changes.contextMenuEnabled);
    }
    if (typeof changes.iconColor === "string") {
      void clockIconController.updateIcon(changes.iconColor);
    }
  });

  // Hydrate alarm and toolbar icon immediately whenever Chrome wakes this MV3 service worker.
  void clockIconController.ensureMinuteAlarm();
  void clockIconController.updateIcon();
}
