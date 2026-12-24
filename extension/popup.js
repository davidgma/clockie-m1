/**
 * Copyright (C) 2026 David Ma
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Purpose: OOP popup and options UI controller for live SVG icon colour customization and context menu toggling.
 * Main use cases:
 * - Hydrate saved preferences via PreferencesStore and render the current minute's tens-digit SVG live.
 * - Apply colour picker, hex input, and Red/Blue/Green preset changes to both preview and toolbar icon in real time.
 * - Debounce storage writes, flush safely on visibilitychange/pagehide, and clean up all listeners and timers via dispose().
 */

import { MessageBus } from "./infrastructure/MessageBus.js";
import { PreferencesStore } from "./infrastructure/PreferencesStore.js";
import {
  ASSET_BASE_PATH,
  DEFAULT_ALIGN_GEMINI_ENTER_KEYS,
  DEFAULT_ICON_COLOR,
  ExtensionContextInvalidatedError,
  formatToolbarTitle,
  getMinuteInfo,
  ICON_RENDER_SIZES,
  IconRenderError,
  MESSAGE_TYPES,
  normalizeHexColor,
  parseAndColorSvg,
  parseHexColor,
  rasterizeSvgElement,
} from "./shared.js";

const DEFAULT_SAVE_DEBOUNCE_MS = 80;

/**
 * Single-responsibility controller for popup.html interactions, live SVG rasterization,
 * and bidirectional synchronization with PreferencesStore and the background service worker.
 */
export class PopupController {
  /**
   * @param {{
   *   elements: {
   *     minuteBadgeEl: HTMLElement,
   *     svgPreviewBoxEl: HTMLElement,
   *     colourPickerEl: HTMLInputElement,
   *     hexInputEl: HTMLInputElement,
   *     colourErrorNoteEl: HTMLElement,
   *     swatchButtons: Iterable<HTMLElement>,
   *     contextMenuSliderEl: HTMLInputElement,
   *     sliderStatusTextEl: HTMLElement,
   *     geminiEnterSliderEl: HTMLInputElement,
   *     geminiSliderStatusTextEl: HTMLElement,
   *   },
   *   preferencesStore: PreferencesStore,
   *   messageBus: MessageBus,
   *   chromeApi?: typeof chrome,
   *   fetchFn?: typeof fetch,
   *   parseAndColorSvgFn?: typeof parseAndColorSvg,
   *   rasterizeSvgElementFn?: typeof rasterizeSvgElement,
   *   svgBasePath?: string,
   *   saveDebounceMs?: number,
   *   win?: Window | EventTarget,
   *   doc?: Document | EventTarget,
   *   onDispose?: () => void,
   * }} options
   */
  constructor({
    elements,
    preferencesStore,
    messageBus,
    chromeApi = globalThis.chrome,
    fetchFn = globalThis.fetch?.bind(globalThis),
    parseAndColorSvgFn = parseAndColorSvg,
    rasterizeSvgElementFn = rasterizeSvgElement,
    svgBasePath = ASSET_BASE_PATH,
    saveDebounceMs = DEFAULT_SAVE_DEBOUNCE_MS,
    win = globalThis.window,
    doc = globalThis.document,
    onDispose,
  }) {
    this._els = {
      ...elements,
      swatchButtons: Array.from(elements.swatchButtons),
    };
    this._preferencesStore = preferencesStore;
    this._messageBus = messageBus;
    this._chrome = chromeApi;
    this._fetch = fetchFn;
    this._parseAndColorSvg = parseAndColorSvgFn;
    this._rasterizeSvgElement = rasterizeSvgElementFn;
    this._svgBasePath = svgBasePath;
    this._saveDebounceMs = saveDebounceMs;
    this._win = win;
    this._doc = doc;
    this._onDispose = onDispose;

    /** @type {Element | null} */
    this._activeSvgElement = null;
    /** @type {string | null} */
    this._activeDigit = null;
    this._currentColor = DEFAULT_ICON_COLOR;
    this._contextMenuEnabled = true;
    this._alignGeminiEnterKeys = DEFAULT_ALIGN_GEMINI_ENTER_KEYS;
    this._iconRenderCounter = 0;

    /** @type {ReturnType<typeof setTimeout> | null} */
    this._storageSaveTimer = null;
    /** @type {string | null} */
    this._pendingColorToSave = null;
    /** @type {ReturnType<typeof setTimeout> | null} */
    this._minuteRefreshTimer = null;

    this._abortController = new AbortController();
    /** @type {(() => void) | null} */
    this._unsubscribeStorage = null;
    this._disposed = false;
  }

  /**
   * Hydrates initial preference values, renders the initial SVG preview, binds DOM/storage events,
   * and schedules the minute-boundary preview refresh timer.
   */
  async init() {
    if (this._disposed) {
      return;
    }

    try {
      const { iconColor, contextMenuEnabled, alignGeminiEnterKeys } =
        await this._preferencesStore.load();
      if (this._disposed) {
        return;
      }

      this._currentColor = iconColor;
      this._els.colourPickerEl.value = iconColor;
      this._els.hexInputEl.value = iconColor;
      this._updateActiveSwatchState(iconColor);
      this._renderSliderState(contextMenuEnabled);
      this._renderGeminiEnterSliderState(alignGeminiEnterKeys);

      await this.loadMinuteSvgPreview(iconColor);
      this._scheduleMinuteRefresh();
    } catch (error) {
      console.error("Failed to initialize popup:", error);
      this._setInlineError("Could not load saved settings.");
    }

    if (!this._disposed) {
      this._bindEvents();
    }
  }

  /**
   * Highlights whichever Red/Blue/Green preset button matches the active hex colour.
   * @param {string} color
   */
  _updateActiveSwatchState(color) {
    const normalized = color.toUpperCase();
    for (const button of this._els.swatchButtons) {
      const swatchColor = (button.getAttribute("data-colour") || "").toUpperCase();
      button.setAttribute("aria-pressed", String(swatchColor === normalized));
    }
  }

  /**
   * Displays a concise validation or persistence note beside the colour heading.
   * @param {string} message
   * @param {boolean} [markInputInvalid]
   */
  _setInlineError(message, markInputInvalid = false) {
    this._els.colourErrorNoteEl.textContent = message;
    if (markInputInvalid) {
      this._els.hexInputEl.classList.add("is-invalid");
    }
  }

  /**
   * Clears any validation or persistence error styling on the hex input.
   */
  _clearHexValidationError() {
    this._els.hexInputEl.classList.remove("is-invalid");
    this._els.colourErrorNoteEl.textContent = "";
  }

  /**
   * Updates the Yes/No switch DOM checked state, ARIA attribute, and text label for the context menu.
   * @param {boolean} enabled
   */
  _renderSliderState(enabled) {
    this._contextMenuEnabled = Boolean(enabled);
    this._els.contextMenuSliderEl.checked = this._contextMenuEnabled;
    this._els.contextMenuSliderEl.setAttribute("aria-checked", String(this._contextMenuEnabled));
    this._els.sliderStatusTextEl.textContent = this._contextMenuEnabled ? "Yes" : "No";
  }

  /**
   * Updates the Yes/No switch DOM checked state, ARIA attribute, and text label for Gemini enter keys.
   * @param {boolean} enabled
   */
  _renderGeminiEnterSliderState(enabled) {
    this._alignGeminiEnterKeys = Boolean(enabled);
    this._els.geminiEnterSliderEl.checked = this._alignGeminiEnterKeys;
    this._els.geminiEnterSliderEl.setAttribute(
      "aria-checked",
      String(this._alignGeminiEnterKeys)
    );
    this._els.geminiSliderStatusTextEl.textContent = this._alignGeminiEnterKeys ? "Yes" : "No";
  }

  /**
   * Notifies the background service worker that the popup already rendered the toolbar icon
   * for this digit + colour, preventing a redundant offscreen render on storage.onChanged.
   *
   * @param {string} digit
   * @param {string} color
   */
  async _notifyBackgroundIconRendered(digit, color) {
    try {
      await this._messageBus.send("background", MESSAGE_TYPES.ICON_RENDERED_BY_POPUP, {
        digit,
        color,
      });
    } catch (error) {
      if (error instanceof ExtensionContextInvalidatedError) {
        console.debug("Skipped popup icon notice after extension reload:", error.message);
        return;
      }
      // Non-fatal if the service worker is waking up; storage.onChanged still keeps it consistent.
      console.debug("Non-fatal popup icon notice failure:", error);
    }
  }

  /**
   * Fetches assets/N{digit}.svg, parses and recolours it into a live DOM <svg>,
   * and updates both the minute badge and toolbar hover tooltip.
   *
   * @param {string} color
   * @param {Date} [now]
   */
  async loadMinuteSvgPreview(color, now = new Date()) {
    const { paddedMinute, firstDigit } = getMinuteInfo(now);
    this._els.minuteBadgeEl.textContent = `:${paddedMinute} (Digit ${firstDigit})`;

    if (this._chrome?.action?.setTitle) {
      void this._chrome.action
        .setTitle({ title: formatToolbarTitle(now) })
        .catch((error) => {
          console.debug("Could not update toolbar tooltip from popup:", error);
        });
    }

    // Reuse the mounted SVG DOM element when the tens digit has not changed.
    if (this._activeSvgElement && this._activeDigit === firstDigit) {
      for (const path of this._activeSvgElement.querySelectorAll("path")) {
        path.setAttribute("fill", color);
      }
      return;
    }

    const svgPath = `${this._svgBasePath}N${firstDigit}.svg`;
    const svgUrl = this._chrome.runtime.getURL(svgPath);
    const response = await this._fetch(svgUrl);
    if (!response.ok) {
      throw new IconRenderError(`Failed to load ${svgPath} (HTTP ${response.status}).`);
    }

    const svgText = await response.text();
    if (this._disposed) {
      return;
    }

    const svgElement = this._parseAndColorSvg(svgText, color);
    this._els.svgPreviewBoxEl.replaceChildren(svgElement);
    this._activeSvgElement = svgElement;
    this._activeDigit = firstDigit;
  }

  /**
   * Updates the live SVG preview immediately and rasterizes updated ImageData directly
   * for chrome.action.setIcon so the toolbar updates smoothly without waiting for alarms.
   *
   * @param {string} rawColor
   * @param {{ syncHexInput?: boolean, updateToolbarIcon?: boolean }} [options]
   */
  async applyFillColorInRealTime(rawColor, options = {}) {
    if (this._disposed) {
      return;
    }

    const { syncHexInput = true, updateToolbarIcon = true } = options;
    const color = normalizeHexColor(rawColor);
    this._currentColor = color;

    this._els.colourPickerEl.value = color;
    if (syncHexInput) {
      this._els.hexInputEl.value = color;
      this._clearHexValidationError();
    }
    this._updateActiveSwatchState(color);

    try {
      if (!this._activeSvgElement) {
        await this.loadMinuteSvgPreview(color);
      } else {
        for (const path of this._activeSvgElement.querySelectorAll("path")) {
          path.setAttribute("fill", color);
        }
      }

      if (!updateToolbarIcon || !this._activeSvgElement || this._disposed) {
        return;
      }

      const currentToken = ++this._iconRenderCounter;
      const renderedDigit = this._activeDigit || getMinuteInfo().firstDigit;
      const imageDataMap = await this._rasterizeSvgElement(
        this._activeSvgElement,
        ICON_RENDER_SIZES
      );

      if (currentToken !== this._iconRenderCounter || this._disposed) {
        return;
      }

      await this._chrome.action.setIcon({ imageData: imageDataMap });
      void this._notifyBackgroundIconRendered(renderedDigit, color);
    } catch (error) {
      console.error("Real-time icon update error:", error);
    }
  }

  /**
   * Flushes any queued colour write to PreferencesStore.
   * During unload (`syncUnload: true`), fires the IPC notice and storage write without awaiting
   * so closing the popup mid-drag never drops the user's colour choice.
   *
   * @param {boolean} [syncUnload]
   */
  async flushPendingColorSave(syncUnload = false) {
    if (this._storageSaveTimer !== null) {
      clearTimeout(this._storageSaveTimer);
      this._storageSaveTimer = null;
    }

    if (this._pendingColorToSave === null) {
      return;
    }

    const colorToCommit = this._pendingColorToSave;
    this._pendingColorToSave = null;
    const digit = this._activeDigit || getMinuteInfo().firstDigit;

    if (syncUnload) {
      void this._notifyBackgroundIconRendered(digit, colorToCommit);
      void this._preferencesStore.saveColor(colorToCommit).catch((error) => {
        console.error("Failed to persist icon colour on popup close:", error);
      });
      return;
    }

    // Await the lightweight IPC ack first so combined.js already knows this colour was rendered.
    await this._notifyBackgroundIconRendered(digit, colorToCommit);
    try {
      await this._preferencesStore.saveColor(colorToCommit);
    } catch (error) {
      console.error("Failed to persist icon colour:", error);
      if (!this._disposed) {
        this._setInlineError("Could not save colour.");
      }
    }
  }

  /**
   * Queues a debounced or immediate colour write to chrome.storage.local.
   * @param {string} rawColor
   * @param {boolean} [immediate]
   */
  saveColorDebounced(rawColor, immediate = false) {
    if (this._disposed) {
      return;
    }

    this._pendingColorToSave = normalizeHexColor(rawColor);

    if (this._storageSaveTimer !== null) {
      clearTimeout(this._storageSaveTimer);
      this._storageSaveTimer = null;
    }

    if (immediate) {
      void this.flushPendingColorSave(false);
    } else {
      this._storageSaveTimer = setTimeout(() => {
        this._storageSaveTimer = null;
        void this.flushPendingColorSave(false);
      }, this._saveDebounceMs);
    }
  }

  /**
   * Commits typed hex input (accepting #RRGGBB or #RGB shorthand).
   * @param {boolean} restoreOnInvalid
   */
  _commitHexInput(restoreOnInvalid) {
    const parsed = parseHexColor(this._els.hexInputEl.value, true);
    if (parsed) {
      this._clearHexValidationError();
      void this.applyFillColorInRealTime(parsed, { syncHexInput: true });
      this.saveColorDebounced(parsed, true);
    } else if (restoreOnInvalid) {
      this._clearHexValidationError();
      this._els.hexInputEl.value = this._currentColor;
    } else {
      this._setInlineError("Use format #RRGGBB", true);
    }
  }

  /**
   * Schedules a lightweight timer just past the next whole minute so the badge and preview stay
   * accurate if the popup or options dialog remains open across a minute boundary.
   */
  _scheduleMinuteRefresh() {
    if (this._minuteRefreshTimer !== null) {
      clearTimeout(this._minuteRefreshTimer);
      this._minuteRefreshTimer = null;
    }
    if (this._disposed) {
      return;
    }

    const now = new Date();
    const msUntilNextMinute = (60 - now.getSeconds()) * 1000 - now.getMilliseconds() + 200;

    this._minuteRefreshTimer = setTimeout(async () => {
      this._minuteRefreshTimer = null;
      if (this._disposed) {
        return;
      }
      try {
        await this.loadMinuteSvgPreview(this._currentColor);
      } catch (error) {
        console.error("Failed to refresh minute preview:", error);
      } finally {
        if (!this._disposed) {
          this._scheduleMinuteRefresh();
        }
      }
    }, Math.max(200, msUntilNextMinute));
  }

  /**
   * Binds all DOM listeners with an AbortController signal and subscribes to PreferencesStore.
   */
  _bindEvents() {
    const { signal } = this._abortController;
    const {
      colourPickerEl,
      hexInputEl,
      swatchButtons,
      contextMenuSliderEl,
      geminiEnterSliderEl,
    } = this._els;

    colourPickerEl.addEventListener(
      "input",
      (event) => {
        const chosenColor = /** @type {HTMLInputElement} */ (event.target).value;
        void this.applyFillColorInRealTime(chosenColor);
        this.saveColorDebounced(chosenColor, false);
      },
      { signal }
    );

    colourPickerEl.addEventListener(
      "change",
      (event) => {
        const chosenColor = /** @type {HTMLInputElement} */ (event.target).value;
        void this.applyFillColorInRealTime(chosenColor);
        this.saveColorDebounced(chosenColor, true);
      },
      { signal }
    );

    hexInputEl.addEventListener(
      "input",
      (event) => {
        const rawValue = /** @type {HTMLInputElement} */ (event.target).value;
        const parsed = parseHexColor(rawValue, false);
        if (parsed) {
          this._clearHexValidationError();
          void this.applyFillColorInRealTime(parsed, { syncHexInput: false });
          this.saveColorDebounced(parsed, false);
        } else if (hexInputEl.classList.contains("is-invalid")) {
          this._clearHexValidationError();
        }
      },
      { signal }
    );

    hexInputEl.addEventListener("blur", () => this._commitHexInput(true), { signal });
    hexInputEl.addEventListener(
      "keydown",
      (event) => {
        if (/** @type {KeyboardEvent} */ (event).key === "Enter") {
          this._commitHexInput(false);
        }
      },
      { signal }
    );

    for (const button of swatchButtons) {
      button.addEventListener(
        "click",
        () => {
          const swatchColor = button.getAttribute("data-colour");
          if (swatchColor) {
            void this.applyFillColorInRealTime(swatchColor);
            this.saveColorDebounced(swatchColor, true);
          }
        },
        { signal }
      );
    }

    contextMenuSliderEl.addEventListener(
      "change",
      async (event) => {
        const previousEnabled = this._contextMenuEnabled;
        const nextEnabled = Boolean(/** @type {HTMLInputElement} */ (event.target).checked);
        this._renderSliderState(nextEnabled);
        try {
          await this._preferencesStore.saveContextMenuEnabled(nextEnabled);
        } catch (error) {
          console.error("Failed to persist context menu toggle:", error);
          if (!this._disposed) {
            this._renderSliderState(previousEnabled);
            this._setInlineError("Could not save menu toggle.");
          }
        }
      },
      { signal }
    );

    geminiEnterSliderEl.addEventListener(
      "change",
      async (event) => {
        const previousEnabled = this._alignGeminiEnterKeys;
        const nextEnabled = Boolean(/** @type {HTMLInputElement} */ (event.target).checked);
        this._renderGeminiEnterSliderState(nextEnabled);
        try {
          await this._preferencesStore.saveAlignGeminiEnterKeys(nextEnabled);
        } catch (error) {
          console.error("Failed to persist Gemini enter keys toggle:", error);
          if (!this._disposed) {
            this._renderGeminiEnterSliderState(previousEnabled);
            this._setInlineError("Could not save Gemini toggle.");
          }
        }
      },
      { signal }
    );

    // Stay synchronized if preferences are changed from another view (e.g., options_ui vs popup).
    this._unsubscribeStorage = this._preferencesStore.subscribe((changes) => {
      if (typeof changes.contextMenuEnabled === "boolean") {
        this._renderSliderState(changes.contextMenuEnabled);
      }

      if (typeof changes.alignGeminiEnterKeys === "boolean") {
        this._renderGeminiEnterSliderState(changes.alignGeminiEnterKeys);
      }

      if (typeof changes.iconColor === "string" && changes.iconColor !== this._currentColor) {
        const isEditingHex = Boolean(this._doc && this._doc.activeElement === hexInputEl);
        void this.applyFillColorInRealTime(changes.iconColor, {
          syncHexInput: !isEditingHex,
          updateToolbarIcon: false,
        });
      }
    });

    if (this._win?.addEventListener) {
      this._win.addEventListener("pagehide", () => this.dispose(), { signal });
    }

    if (this._doc?.addEventListener) {
      this._doc.addEventListener(
        "visibilitychange",
        () => {
          if (/** @type {Document} */ (this._doc).visibilityState === "hidden") {
            void this.flushPendingColorSave(true);
          }
        },
        { signal }
      );
    }
  }

  /**
   * Flushes any pending colour write, clears timers, removes all DOM/storage listeners,
   * and invokes any owning teardown hook.
   */
  dispose() {
    if (this._disposed) {
      return;
    }

    void this.flushPendingColorSave(true);
    this._disposed = true;

    if (this._storageSaveTimer !== null) {
      clearTimeout(this._storageSaveTimer);
      this._storageSaveTimer = null;
    }
    if (this._minuteRefreshTimer !== null) {
      clearTimeout(this._minuteRefreshTimer);
      this._minuteRefreshTimer = null;
    }

    this._abortController.abort();

    if (this._unsubscribeStorage) {
      this._unsubscribeStorage();
      this._unsubscribeStorage = null;
    }

    if (typeof this._onDispose === "function") {
      this._onDispose();
    }
  }
}

/**
 * Composition root for the popup/options page wiring MessageBus, PreferencesStore, and PopupController.
 * @param {Document} [doc]
 */
export function createPopupServices(doc = document) {
  const messageBus = new MessageBus();
  const preferencesStore = new PreferencesStore();

  const elements = {
    minuteBadgeEl: /** @type {HTMLElement} */ (doc.getElementById("minute-badge")),
    svgPreviewBoxEl: /** @type {HTMLElement} */ (doc.getElementById("svg-preview-box")),
    colourPickerEl: /** @type {HTMLInputElement} */ (doc.getElementById("colour-picker")),
    hexInputEl: /** @type {HTMLInputElement} */ (doc.getElementById("hex-input")),
    colourErrorNoteEl: /** @type {HTMLElement} */ (doc.getElementById("colour-error-note")),
    swatchButtons: doc.querySelectorAll(".swatch-btn"),
    contextMenuSliderEl: /** @type {HTMLInputElement} */ (doc.getElementById("context-menu-slider")),
    sliderStatusTextEl: /** @type {HTMLElement} */ (doc.getElementById("slider-status-text")),
    geminiEnterSliderEl: /** @type {HTMLInputElement} */ (doc.getElementById("gemini-enter-slider")),
    geminiSliderStatusTextEl: /** @type {HTMLElement} */ (
      doc.getElementById("gemini-slider-status-text")
    ),
  };

  const controller = new PopupController({
    elements,
    preferencesStore,
    messageBus,
    onDispose: () => {
      preferencesStore.dispose();
      messageBus.dispose();
    },
  });

  return {
    messageBus,
    preferencesStore,
    controller,
    dispose: () => controller.dispose(),
  };
}

// Auto-bootstrap when loaded inside extension/popup.html (skipped during Node unit tests).
if (typeof document !== "undefined" && document.getElementById("svg-preview-box")) {
  const { controller } = createPopupServices(document);
  void controller.init();
}
