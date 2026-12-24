/**
 * Copyright (C) 2026 David Ma
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Purpose: MV3 classic content script for https://gemini.google.com/* that aligns Enter key
 * behaviour in Gemini's prompt composer with Google AI Studio when enabled.
 * Main use cases:
 * - Hydrate `alignGeminiEnterKeys` from chrome.storage.local and react live to chrome.storage.onChanged.
 * - Intercept capture-phase Enter keydowns inside Gemini's prompt editor so plain Enter inserts a newline,
 *   Ctrl+Enter (or Cmd+Enter on macOS) sends the prompt, and Shift+Enter / IME composition stay untouched.
 * - Detach all DOM and storage listeners cleanly on pagehide via dispose().
 */

(() => {
  "use strict";

  // Mirrors STORAGE_KEYS.ALIGN_GEMINI_ENTER_KEYS and DEFAULT_ALIGN_GEMINI_ENTER_KEYS in shared.js
  // (MV3 content scripts run as classic scripts without ES module imports).
  const STORAGE_KEY = "alignGeminiEnterKeys";
  const DEFAULT_ENABLED = false;

  // Generic editable/accessibility selectors so detection survives Gemini custom-tag or class renames.
  const PROMPT_EDITOR_SELECTOR = '[contenteditable="true"], [role="textbox"], textarea';

  // Exclude modal dialogs and search landmarks so Enter keeps native submit behaviour outside the composer.
  const EXCLUDED_CONTAINER_SELECTOR =
    'mat-dialog-container, [role="dialog"], [aria-modal="true"], [role="search"]';

  // Layered fallback selectors for the Send button, searched near the prompt container before document-wide lookup.
  const SEND_BUTTON_SELECTORS = [
    'button[aria-label*="send" i]',
    'button[aria-label*="submit" i]',
    'button[data-test-id*="send" i]',
    "button.send-button",
  ];

  /**
   * Self-contained OOP controller managing Gemini Enter-key remapping and listener lifecycle.
   */
  class GeminiEnterKeyController {
    /**
     * @param {{ win?: Window, doc?: Document, chromeApi?: typeof chrome }} [options]
     */
    constructor({
      win = globalThis.window,
      doc = globalThis.document,
      chromeApi = globalThis.chrome,
    } = {}) {
      this._win = win;
      this._doc = doc;
      this._chrome = chromeApi;

      this._enabled = DEFAULT_ENABLED;
      // Recursion guard preventing our own synthetic fallback KeyboardEvents from being re-intercepted.
      this._isDispatchingSynthetic = false;
      this._disposed = false;
      this._storageListenerAttached = false;
      this._abortController = new AbortController();

      this._boundOnKeyDown = this._handleKeyDown.bind(this);
      this._boundOnStorageChanged = this._handleStorageChanged.bind(this);
    }

    /**
     * Loads the saved preference and attaches capture-phase keydown, storage, and pagehide listeners.
     */
    async init() {
      if (this._disposed) {
        return;
      }

      this._bindListeners();

      try {
        const stored = await this._chrome?.storage?.local?.get({
          [STORAGE_KEY]: DEFAULT_ENABLED,
        });
        if (!this._disposed && stored) {
          this._enabled = Boolean(stored[STORAGE_KEY]);
        }
      } catch (error) {
        console.debug("Could not read alignGeminiEnterKeys preference:", error);
      }
    }

    /**
     * Registers capture-phase keyboard interception, live storage updates, and unload cleanup.
     */
    _bindListeners() {
      const { signal } = this._abortController;

      if (this._win?.addEventListener) {
        // Capture phase ensures our handler runs before Gemini's Angular/Quill keydown listeners.
        this._win.addEventListener("keydown", this._boundOnKeyDown, { capture: true, signal });
        this._win.addEventListener("pagehide", () => this.dispose(), { once: true, signal });
      }

      if (this._chrome?.storage?.onChanged && !this._storageListenerAttached) {
        this._chrome.storage.onChanged.addListener(this._boundOnStorageChanged);
        this._storageListenerAttached = true;
      }
    }

    /**
     * Updates the in-memory toggle immediately when the user flips the popup/options switch.
     * @param {Record<string, chrome.storage.StorageChange>} changes
     * @param {string} areaName
     */
    _handleStorageChanged(changes, areaName) {
      if (this._disposed || areaName !== "local") {
        return;
      }
      if (Object.prototype.hasOwnProperty.call(changes, STORAGE_KEY)) {
        this._enabled = Boolean(changes[STORAGE_KEY].newValue);
      }
    }

    /**
     * Resolves the Gemini prompt editor element for a keydown event (including Shadow DOM composed paths).
     * @param {KeyboardEvent} event
     * @returns {HTMLElement | null}
     */
    _resolvePromptTarget(event) {
      const candidates =
        typeof event.composedPath === "function" ? event.composedPath() : [event.target];

      for (const node of candidates) {
        if (node && typeof /** @type {Element} */ (node).closest === "function") {
          const match = /** @type {Element} */ (node).closest(PROMPT_EDITOR_SELECTOR);
          if (!match) {
            continue;
          }

          // Skip single-line <input> controls, explicitly single-line textboxes, and modal/search inputs.
          const isSingleLineTextbox =
            typeof match.getAttribute === "function" &&
            match.getAttribute("aria-multiline") === "false";
          if (
            match.tagName === "INPUT" ||
            isSingleLineTextbox ||
            match.closest(EXCLUDED_CONTAINER_SELECTOR)
          ) {
            return null;
          }

          return /** @type {HTMLElement} */ (match);
        }
      }

      return null;
    }

    /**
     * Capture-phase keydown handler implementing AI Studio-aligned Enter / Ctrl+Enter semantics.
     * @param {KeyboardEvent} event
     */
    _handleKeyDown(event) {
      if (!this._enabled || this._disposed || this._isDispatchingSynthetic) {
        return;
      }

      // Never interfere with non-Enter keys or active IME composition (keyCode 229 is standard IME marker).
      if (event.key !== "Enter" || event.isComposing || event.keyCode === 229) {
        return;
      }

      const promptEl = this._resolvePromptTarget(event);
      if (!promptEl) {
        return;
      }

      // Leave Shift+Enter completely untouched so native newline insertion works as expected.
      if (event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey) {
        return;
      }

      // Plain Enter -> block Gemini's send handler and insert a newline cleanly.
      if (!event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey) {
        event.preventDefault();
        event.stopPropagation();
        if (typeof event.stopImmediatePropagation === "function") {
          event.stopImmediatePropagation();
        }
        this._insertNewline(promptEl);
        return;
      }

      // Ctrl+Enter (Windows/Linux) or Cmd+Enter (macOS) -> send the prompt.
      if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey) {
        event.preventDefault();
        event.stopPropagation();
        if (typeof event.stopImmediatePropagation === "function") {
          event.stopImmediatePropagation();
        }
        // Ignore auto-repeat while holding Ctrl/Cmd+Enter down so prompts are never double-sent.
        if (event.repeat) {
          return;
        }
        this._triggerSend(promptEl);
      }
    }

    /**
     * Inserts a newline inside either a plain <textarea> or Gemini's contenteditable rich-textarea.
     * @param {HTMLElement} promptEl
     */
    _insertNewline(promptEl) {
      if (promptEl.tagName === "TEXTAREA") {
        const textarea = /** @type {HTMLTextAreaElement} */ (promptEl);
        const start = typeof textarea.selectionStart === "number" ? textarea.selectionStart : textarea.value.length;
        const end = typeof textarea.selectionEnd === "number" ? textarea.selectionEnd : start;

        if (typeof textarea.setRangeText === "function") {
          textarea.setRangeText("\n", start, end, "end");
        } else {
          textarea.value = `${textarea.value.slice(0, start)}\n${textarea.value.slice(end)}`;
          textarea.selectionStart = start + 1;
          textarea.selectionEnd = start + 1;
        }

        const InputEventCtor = this._win?.InputEvent || globalThis.InputEvent;
        const inputEvent = InputEventCtor
          ? new InputEventCtor("input", {
              bubbles: true,
              inputType: "insertLineBreak",
            })
          : new Event("input", { bubbles: true });
        textarea.dispatchEvent(inputEvent);
        return;
      }

      // For contenteditable editors (Gemini's Quill-backed rich-textarea), execCommand('insertLineBreak')
      // updates the DOM, selection, undo stack, and editor MutationObserver synchronously.
      let inserted = false;
      if (typeof this._doc?.execCommand === "function") {
        try {
          inserted = Boolean(this._doc.execCommand("insertLineBreak"));
        } catch (error) {
          console.debug("execCommand('insertLineBreak') threw, falling back:", error);
          inserted = false;
        }
      }

      if (!inserted) {
        this._dispatchGuardedEnter(promptEl, { shiftKey: true });
      }
    }

    /**
     * Triggers Gemini's send action by dispatching a guarded plain Enter keydown first,
     * falling back to clicking the nearest enabled Send button if the editor did not consume it.
     * @param {HTMLElement} promptEl
     */
    _triggerSend(promptEl) {
      const handledByEditor = this._dispatchGuardedEnter(promptEl, { shiftKey: false });
      if (handledByEditor) {
        return;
      }

      const sendButton = this._findEnabledSendButton(promptEl);
      if (sendButton) {
        sendButton.click();
      }
    }

    /**
     * Finds the first visible, enabled Send button near the prompt's container, falling back to document-wide search.
     * @param {HTMLElement} [promptEl]
     * @returns {HTMLButtonElement | null}
     */
    _findEnabledSendButton(promptEl) {
      /** @type {Array<{ querySelectorAll?: (selector: string) => Iterable<Element> }>} */
      const searchRoots = [];
      let ancestor = promptEl?.parentElement || null;
      for (let depth = 0; depth < 5 && ancestor; depth++) {
        searchRoots.push(ancestor);
        ancestor = ancestor.parentElement || null;
      }
      if (this._doc && typeof this._doc.querySelectorAll === "function") {
        searchRoots.push(this._doc);
      }

      for (const root of searchRoots) {
        if (typeof root.querySelectorAll !== "function") {
          continue;
        }
        for (const selector of SEND_BUTTON_SELECTORS) {
          const matches = root.querySelectorAll(selector);
          for (const node of matches) {
            const button = /** @type {HTMLButtonElement} */ (node);
            const ariaDisabled =
              typeof button.getAttribute === "function" &&
              button.getAttribute("aria-disabled") === "true";
            if (button.disabled || ariaDisabled || button.hidden) {
              continue;
            }

            if (typeof this._win?.getComputedStyle === "function") {
              const style = this._win.getComputedStyle(button);
              if (style && (style.display === "none" || style.visibility === "hidden")) {
                continue;
              }
            }

            return button;
          }
        }
      }

      return null;
    }

    /**
     * Dispatches a synthetic Enter KeyboardEvent while the recursion guard is active.
     * Returns true when a listener canceled (handled) the event via preventDefault().
     * @param {HTMLElement} target
     * @param {{ shiftKey: boolean }} modifiers
     * @returns {boolean}
     */
    _dispatchGuardedEnter(target, { shiftKey }) {
      const KeyboardEventCtor = this._win?.KeyboardEvent || globalThis.KeyboardEvent;
      if (!KeyboardEventCtor || typeof target.dispatchEvent !== "function") {
        return false;
      }

      this._isDispatchingSynthetic = true;
      try {
        const syntheticEvent = new KeyboardEventCtor("keydown", {
          key: "Enter",
          code: "Enter",
          keyCode: 13,
          which: 13,
          shiftKey,
          bubbles: true,
          cancelable: true,
        });
        return !target.dispatchEvent(syntheticEvent);
      } finally {
        this._isDispatchingSynthetic = false;
      }
    }

    /**
     * Detaches all DOM and chrome.storage listeners registered by this content script.
     */
    dispose() {
      if (this._disposed) {
        return;
      }
      this._disposed = true;
      this._abortController.abort();

      if (this._storageListenerAttached && this._chrome?.storage?.onChanged) {
        this._chrome.storage.onChanged.removeListener(this._boundOnStorageChanged);
        this._storageListenerAttached = false;
      }
    }
  }

  const controller = new GeminiEnterKeyController();
  void controller.init();
})();
