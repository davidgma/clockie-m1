/**
 * Copyright (C) 2026 David Ma
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Purpose: Authoritative OOP storage adapter over chrome.storage.local for extension preferences.
 * Main use cases:
 * - Hydrate validated user preferences (`iconColor`, `contextMenuEnabled`, `alignGeminiEnterKeys`) on wake-up.
 * - Persist minimal default values on install/startup without triggering redundant storage change storms.
 * - Subscribe to local storage changes with clean unsubscribe and dispose() lifecycle teardown.
 */

import {
  DEFAULT_ALIGN_GEMINI_ENTER_KEYS,
  DEFAULT_CONTEXT_MENU_ENABLED,
  DEFAULT_ICON_COLOR,
  ExtensionContextInvalidatedError,
  isContextInvalidatedError,
  normalizeHexColor,
  parseHexColor,
  STORAGE_KEYS,
  StorageError,
  ValidationError,
} from "../shared.js";

/**
 * Single-responsibility persistence layer for extension user preferences.
 */
export class PreferencesStore {
  /**
   * @param {typeof chrome} [chromeApi] Injected Chrome extension API object (defaults to globalThis.chrome).
   */
  constructor(chromeApi = globalThis.chrome) {
    this._chrome = chromeApi;
    /** @type {Set<(changes: { iconColor?: string, contextMenuEnabled?: boolean, alignGeminiEnterKeys?: boolean }) => void>} */
    this._subscribers = new Set();
    this._disposed = false;
    this._listenerAttached = false;
    this._boundOnStorageChanged = this._handleStorageChanged.bind(this);
  }

  /**
   * Translates raw Chrome storage exceptions into typed StorageError or ExtensionContextInvalidatedError.
   * @param {string} action
   * @param {unknown} error
   * @returns {never}
   */
  _rethrowStorageError(action, error) {
    if (error instanceof StorageError || error instanceof ExtensionContextInvalidatedError) {
      throw error;
    }
    if (isContextInvalidatedError(error)) {
      throw new ExtensionContextInvalidatedError(
        `Extension context invalidated during storage ${action}.`,
        { cause: error }
      );
    }
    throw new StorageError(`Failed to ${action} extension preferences.`, { cause: error });
  }

  /**
   * Reads and normalizes all extension preferences from chrome.storage.local.
   * @returns {Promise<{ iconColor: string, contextMenuEnabled: boolean, alignGeminiEnterKeys: boolean }>}
   */
  async load() {
    try {
      const raw = await this._chrome.storage.local.get({
        [STORAGE_KEYS.ICON_COLOR]: DEFAULT_ICON_COLOR,
        [STORAGE_KEYS.CONTEXT_MENU_ENABLED]: DEFAULT_CONTEXT_MENU_ENABLED,
        [STORAGE_KEYS.ALIGN_GEMINI_ENTER_KEYS]: DEFAULT_ALIGN_GEMINI_ENTER_KEYS,
      });

      return {
        iconColor: normalizeHexColor(raw[STORAGE_KEYS.ICON_COLOR]),
        contextMenuEnabled:
          typeof raw[STORAGE_KEYS.CONTEXT_MENU_ENABLED] === "boolean"
            ? raw[STORAGE_KEYS.CONTEXT_MENU_ENABLED]
            : DEFAULT_CONTEXT_MENU_ENABLED,
        alignGeminiEnterKeys:
          typeof raw[STORAGE_KEYS.ALIGN_GEMINI_ENTER_KEYS] === "boolean"
            ? raw[STORAGE_KEYS.ALIGN_GEMINI_ENTER_KEYS]
            : DEFAULT_ALIGN_GEMINI_ENTER_KEYS,
      };
    } catch (error) {
      this._rethrowStorageError("load", error);
    }
  }

  /**
   * Ensures valid defaults exist in storage, writing ONLY missing or invalid keys
   * so startup/reload does not emit an unnecessary storage.onChanged burst.
   * @returns {Promise<{ iconColor: string, contextMenuEnabled: boolean, alignGeminiEnterKeys: boolean }>}
   */
  async ensureDefaults() {
    try {
      const raw = await this._chrome.storage.local.get([
        STORAGE_KEYS.ICON_COLOR,
        STORAGE_KEYS.CONTEXT_MENU_ENABLED,
        STORAGE_KEYS.ALIGN_GEMINI_ENTER_KEYS,
      ]);

      const normalizedColor = normalizeHexColor(raw[STORAGE_KEYS.ICON_COLOR]);
      const normalizedMenuEnabled =
        typeof raw[STORAGE_KEYS.CONTEXT_MENU_ENABLED] === "boolean"
          ? raw[STORAGE_KEYS.CONTEXT_MENU_ENABLED]
          : DEFAULT_CONTEXT_MENU_ENABLED;
      const normalizedGeminiKeys =
        typeof raw[STORAGE_KEYS.ALIGN_GEMINI_ENTER_KEYS] === "boolean"
          ? raw[STORAGE_KEYS.ALIGN_GEMINI_ENTER_KEYS]
          : DEFAULT_ALIGN_GEMINI_ENTER_KEYS;

      const updatesToPersist = {};
      if (raw[STORAGE_KEYS.ICON_COLOR] !== normalizedColor) {
        updatesToPersist[STORAGE_KEYS.ICON_COLOR] = normalizedColor;
      }
      if (raw[STORAGE_KEYS.CONTEXT_MENU_ENABLED] !== normalizedMenuEnabled) {
        updatesToPersist[STORAGE_KEYS.CONTEXT_MENU_ENABLED] = normalizedMenuEnabled;
      }
      if (raw[STORAGE_KEYS.ALIGN_GEMINI_ENTER_KEYS] !== normalizedGeminiKeys) {
        updatesToPersist[STORAGE_KEYS.ALIGN_GEMINI_ENTER_KEYS] = normalizedGeminiKeys;
      }

      if (Object.keys(updatesToPersist).length > 0) {
        await this._chrome.storage.local.set(updatesToPersist);
      }

      return {
        iconColor: normalizedColor,
        contextMenuEnabled: normalizedMenuEnabled,
        alignGeminiEnterKeys: normalizedGeminiKeys,
      };
    } catch (error) {
      this._rethrowStorageError("initialize defaults for", error);
    }
  }

  /**
   * Validates and persists the user's chosen SVG fill colour.
   * @param {string} rawColor
   * @returns {Promise<string>} Canonical uppercase "#RRGGBB" colour saved.
   */
  async saveColor(rawColor) {
    const parsed = parseHexColor(rawColor, false);
    if (!parsed) {
      throw new ValidationError(`Invalid hex colour '${String(rawColor)}'. Expected '#RRGGBB'.`);
    }

    try {
      await this._chrome.storage.local.set({ [STORAGE_KEYS.ICON_COLOR]: parsed });
      return parsed;
    } catch (error) {
      this._rethrowStorageError("save icon colour in", error);
    }
  }

  /**
   * Validates and persists whether the 'Open link in new tab and go' context menu item is enabled.
   * @param {boolean} enabled
   * @returns {Promise<boolean>}
   */
  async saveContextMenuEnabled(enabled) {
    if (typeof enabled !== "boolean") {
      throw new ValidationError("contextMenuEnabled preference must be a boolean.");
    }

    try {
      await this._chrome.storage.local.set({ [STORAGE_KEYS.CONTEXT_MENU_ENABLED]: enabled });
      return enabled;
    } catch (error) {
      this._rethrowStorageError("save context menu preference in", error);
    }
  }

  /**
   * Validates and persists whether Gemini chat Enter keys are aligned with Google AI Studio.
   * @param {boolean} enabled
   * @returns {Promise<boolean>}
   */
  async saveAlignGeminiEnterKeys(enabled) {
    if (typeof enabled !== "boolean") {
      throw new ValidationError("alignGeminiEnterKeys preference must be a boolean.");
    }

    try {
      await this._chrome.storage.local.set({ [STORAGE_KEYS.ALIGN_GEMINI_ENTER_KEYS]: enabled });
      return enabled;
    } catch (error) {
      this._rethrowStorageError("save Gemini enter key preference in", error);
    }
  }

  /**
   * Subscribes to normalized preference updates emitted by chrome.storage.onChanged ("local" area).
   * @param {(changes: { iconColor?: string, contextMenuEnabled?: boolean, alignGeminiEnterKeys?: boolean }) => void} listener
   * @returns {() => void} Unsubscribe callback.
   */
  subscribe(listener) {
    if (this._disposed) {
      throw new StorageError("Cannot subscribe to a disposed PreferencesStore.");
    }
    if (typeof listener !== "function") {
      throw new ValidationError("Storage subscriber must be a function.");
    }

    if (!this._listenerAttached && this._chrome?.storage?.onChanged) {
      this._chrome.storage.onChanged.addListener(this._boundOnStorageChanged);
      this._listenerAttached = true;
    }

    this._subscribers.add(listener);
    return () => {
      this._subscribers.delete(listener);
    };
  }

  /**
   * Normalizes raw chrome.storage.onChanged payloads and fans out to subscribers.
   * @param {Record<string, chrome.storage.StorageChange>} changes
   * @param {string} areaName
   */
  _handleStorageChanged(changes, areaName) {
    if (this._disposed || areaName !== "local") {
      return;
    }

    /** @type {{ iconColor?: string, contextMenuEnabled?: boolean, alignGeminiEnterKeys?: boolean }} */
    const normalizedChanges = {};
    let hasRelevantChange = false;

    if (changes[STORAGE_KEYS.ICON_COLOR]) {
      normalizedChanges.iconColor = normalizeHexColor(changes[STORAGE_KEYS.ICON_COLOR].newValue);
      hasRelevantChange = true;
    }
    if (changes[STORAGE_KEYS.CONTEXT_MENU_ENABLED]) {
      normalizedChanges.contextMenuEnabled = Boolean(
        changes[STORAGE_KEYS.CONTEXT_MENU_ENABLED].newValue
      );
      hasRelevantChange = true;
    }
    if (changes[STORAGE_KEYS.ALIGN_GEMINI_ENTER_KEYS]) {
      normalizedChanges.alignGeminiEnterKeys = Boolean(
        changes[STORAGE_KEYS.ALIGN_GEMINI_ENTER_KEYS].newValue
      );
      hasRelevantChange = true;
    }

    if (!hasRelevantChange) {
      return;
    }

    for (const subscriber of this._subscribers) {
      try {
        subscriber(normalizedChanges);
      } catch (error) {
        console.error("PreferencesStore subscriber threw an error:", error);
      }
    }
  }

  /**
   * Removes the underlying chrome.storage.onChanged listener and clears subscribers.
   */
  dispose() {
    if (this._disposed) {
      return;
    }
    this._disposed = true;
    this._subscribers.clear();

    if (this._listenerAttached && this._chrome?.storage?.onChanged) {
      this._chrome.storage.onChanged.removeListener(this._boundOnStorageChanged);
      this._listenerAttached = false;
    }
  }
}
