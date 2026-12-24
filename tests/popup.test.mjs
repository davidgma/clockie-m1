/**
 * Purpose: Node unit tests for Stage 3 PopupController OOP lifecycle, validation, and error feedback.
 * Main use cases:
 * - Verify initial hydration from PreferencesStore and SVG preview mounting from assets/.
 * - Verify hex validation (#RRGGBB, #RGB shorthand, inline error vs blur restore).
 * - Verify debounced colour save flushing cleanly on pagehide/dispose() and detaching all listeners.
 * - Verify storage error UX (inline error message and slider rollback) and cross-view storage sync.
 */

import assert from "node:assert/strict";
import test from "node:test";

import { MessageBus } from "../extension/infrastructure/MessageBus.js";
import { PreferencesStore } from "../extension/infrastructure/PreferencesStore.js";
import { PopupController } from "../extension/popup.js";
import { MESSAGE_TYPES, STORAGE_KEYS } from "../extension/shared.js";

/**
 * Lightweight EventTarget-backed fake DOM element supporting attributes, classList, and value/checked.
 */
class FakeElement extends EventTarget {
  constructor(attrs = {}) {
    super();
    this._attrs = new Map(Object.entries(attrs));
    this._classes = new Set();
    this.textContent = "";
    this.value = "";
    this.checked = false;
    this.children = [];
    this.classList = {
      add: (cls) => this._classes.add(cls),
      remove: (cls) => this._classes.delete(cls),
      contains: (cls) => this._classes.has(cls),
    };
  }

  getAttribute(name) {
    return this._attrs.has(name) ? this._attrs.get(name) : null;
  }

  setAttribute(name, value) {
    this._attrs.set(name, String(value));
  }

  replaceChildren(...nodes) {
    this.children = nodes;
  }

  dispatch(type, extra = {}) {
    const event = new Event(type);
    Object.defineProperty(event, "target", { value: this, enumerable: true });
    Object.assign(event, extra);
    this.dispatchEvent(event);
  }
}

/**
 * Creates a fake parsed SVG element with a single <path> tracking fill attribute mutations.
 */
function createFakeSvgElement(initialColor) {
  const path = {
    fill: initialColor,
    setAttribute(name, val) {
      if (name === "fill") {
        this.fill = val;
      }
    },
  };
  return {
    path,
    querySelectorAll: (selector) => (selector === "path" ? [path] : []),
  };
}

/**
 * Builds an isolated PopupController test harness with fake DOM elements and fake Chrome APIs.
 */
function createPopupHarness(initialStorage = {}) {
  const localData = { ...initialStorage };
  const storageListeners = new Set();
  const sentMessages = [];
  const actionIcons = [];
  const actionTitles = [];
  const fetchedUrls = [];

  const chromeApi = {
    runtime: {
      id: "kkmoamhhecacclkpfeflfmegoklfcchf",
      getURL: (path) => `chrome-extension://kkmoamhhecacclkpfeflfmegoklfcchf/${path}`,
      sendMessage: async (msg) => {
        sentMessages.push(msg);
        return { ok: true };
      },
      onMessage: { addListener: () => {}, removeListener: () => {} },
    },
    storage: {
      local: {
        get: async (defaults) => ({ ...defaults, ...localData }),
        set: async (updates) => {
          const changes = {};
          for (const [k, v] of Object.entries(updates)) {
            changes[k] = { oldValue: localData[k], newValue: v };
            localData[k] = v;
          }
          for (const listener of storageListeners) {
            listener(changes, "local");
          }
        },
      },
      onChanged: {
        addListener: (fn) => storageListeners.add(fn),
        removeListener: (fn) => storageListeners.delete(fn),
      },
    },
    action: {
      setIcon: async (details) => actionIcons.push(details),
      setTitle: async (details) => actionTitles.push(details),
    },
  };

  const elements = {
    minuteBadgeEl: new FakeElement(),
    svgPreviewBoxEl: new FakeElement(),
    colourPickerEl: new FakeElement(),
    hexInputEl: new FakeElement(),
    colourErrorNoteEl: new FakeElement(),
    swatchButtons: [
      new FakeElement({ "data-colour": "#FF0000", "aria-pressed": "false" }),
      new FakeElement({ "data-colour": "#2563EB", "aria-pressed": "false" }),
      new FakeElement({ "data-colour": "#16A34A", "aria-pressed": "false" }),
    ],
    contextMenuSliderEl: new FakeElement(),
    sliderStatusTextEl: new FakeElement(),
    geminiEnterSliderEl: new FakeElement(),
    geminiSliderStatusTextEl: new FakeElement(),
  };

  const fakeWin = new EventTarget();
  const fakeDoc = new EventTarget();
  fakeDoc.activeElement = null;
  fakeDoc.visibilityState = "visible";

  const messageBus = new MessageBus(chromeApi);
  const preferencesStore = new PreferencesStore(chromeApi);

  const controller = new PopupController({
    elements,
    preferencesStore,
    messageBus,
    chromeApi,
    fetchFn: async (url) => {
      fetchedUrls.push(url);
      return { ok: true, status: 200, text: async () => "<svg><path fill='#000'/></svg>" };
    },
    parseAndColorSvgFn: (_svgText, color) => createFakeSvgElement(color),
    rasterizeSvgElementFn: async () => ({ 16: { width: 16, height: 16 } }),
    saveDebounceMs: 25,
    win: fakeWin,
    doc: fakeDoc,
    onDispose: () => {
      preferencesStore.dispose();
      messageBus.dispose();
    },
  });

  return {
    controller,
    elements,
    chromeApi,
    localData,
    storageListeners,
    sentMessages,
    actionIcons,
    actionTitles,
    fetchedUrls,
    fakeWin,
    fakeDoc,
  };
}

test("PopupController hydrates preferences from PreferencesStore and loads SVG from assets/", async () => {
  const harness = createPopupHarness({
    [STORAGE_KEYS.ICON_COLOR]: "#2563EB",
    [STORAGE_KEYS.CONTEXT_MENU_ENABLED]: false,
  });

  await harness.controller.init();

  assert.equal(harness.elements.colourPickerEl.value, "#2563EB");
  assert.equal(harness.elements.hexInputEl.value, "#2563EB");
  assert.equal(harness.elements.swatchButtons[1].getAttribute("aria-pressed"), "true");
  assert.equal(harness.elements.contextMenuSliderEl.checked, false);
  assert.equal(harness.elements.sliderStatusTextEl.textContent, "No");
  assert.equal(harness.elements.geminiEnterSliderEl.checked, false);
  assert.equal(harness.elements.geminiSliderStatusTextEl.textContent, "No");
  assert.equal(harness.elements.svgPreviewBoxEl.children.length, 1);
  assert.match(harness.fetchedUrls[0], /\/assets\/N\d\.svg$/);

  // Toggling the Gemini enter keys switch persists to chrome.storage.local and updates status text.
  harness.elements.geminiEnterSliderEl.checked = true;
  harness.elements.geminiEnterSliderEl.dispatch("change");
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(harness.localData[STORAGE_KEYS.ALIGN_GEMINI_ENTER_KEYS], true);
  assert.equal(harness.elements.geminiSliderStatusTextEl.textContent, "Yes");

  harness.controller.dispose();
});

test("PopupController validates hex input (#RGB shorthand, inline error on Enter, restore on blur)", async () => {
  const harness = createPopupHarness({ [STORAGE_KEYS.ICON_COLOR]: "#FF0000" });
  await harness.controller.init();

  // Invalid Enter shows inline error without changing active colour.
  harness.elements.hexInputEl.value = "zzzzzz";
  harness.elements.hexInputEl.dispatch("keydown", { key: "Enter" });
  assert.equal(harness.elements.hexInputEl.classList.contains("is-invalid"), true);
  assert.equal(harness.elements.colourErrorNoteEl.textContent, "Use format #RRGGBB");

  // Blur restores previous valid colour and clears error styling.
  harness.elements.hexInputEl.dispatch("blur");
  assert.equal(harness.elements.hexInputEl.value, "#FF0000");
  assert.equal(harness.elements.hexInputEl.classList.contains("is-invalid"), false);
  assert.equal(harness.elements.colourErrorNoteEl.textContent, "");

  // Valid 3-digit shorthand expands on Enter and persists canonical 6-digit hex.
  harness.elements.hexInputEl.value = "#0f8";
  harness.elements.hexInputEl.dispatch("keydown", { key: "Enter" });
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(harness.elements.hexInputEl.value, "#00FF88");
  assert.equal(harness.localData[STORAGE_KEYS.ICON_COLOR], "#00FF88");

  harness.controller.dispose();
});

test("PopupController flushes pending debounced save on pagehide/dispose() and detaches listeners", async () => {
  const harness = createPopupHarness({ [STORAGE_KEYS.ICON_COLOR]: "#FF0000" });
  await harness.controller.init();

  // Simulate dragging the colour picker (debounced) then immediately closing popup via pagehide.
  harness.elements.colourPickerEl.value = "#16A34A";
  harness.elements.colourPickerEl.dispatch("input");
  harness.fakeWin.dispatchEvent(new Event("pagehide"));

  await new Promise((resolve) => setTimeout(resolve, 10));

  // Pending colour must have been flushed to storage and notified to background.
  assert.equal(harness.localData[STORAGE_KEYS.ICON_COLOR], "#16A34A");
  assert.ok(
    harness.sentMessages.some(
      (msg) =>
        msg.target === "background" &&
        msg.type === MESSAGE_TYPES.ICON_RENDERED_BY_POPUP &&
        msg.color === "#16A34A"
    )
  );
  assert.equal(harness.storageListeners.size, 0);

  // Subsequent DOM events after dispose() must be ignored (AbortController aborted).
  harness.elements.swatchButtons[0].dispatch("click");
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(harness.localData[STORAGE_KEYS.ICON_COLOR], "#16A34A");
});

test("PopupController reverts slider on storage error and syncs cross-view updates without re-rendering toolbar", async () => {
  const harness = createPopupHarness({
    [STORAGE_KEYS.ICON_COLOR]: "#FF0000",
    [STORAGE_KEYS.CONTEXT_MENU_ENABLED]: true,
  });
  await harness.controller.init();

  // Cross-view storage change updates preview colour without calling chrome.action.setIcon.
  const [rawStorageListener] = harness.storageListeners;
  rawStorageListener({ [STORAGE_KEYS.ICON_COLOR]: { newValue: "#16A34A" } }, "local");
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(harness.elements.colourPickerEl.value, "#16A34A");
  assert.equal(harness.actionIcons.length, 0);

  // Simulate storage failure when toggling the slider -> must revert slider to true + show error note.
  harness.chromeApi.storage.local.set = async () => {
    throw new Error("Quota exceeded");
  };
  harness.elements.contextMenuSliderEl.checked = false;
  harness.elements.contextMenuSliderEl.dispatch("change");
  await new Promise((resolve) => setTimeout(resolve, 10));

  assert.equal(harness.elements.contextMenuSliderEl.checked, true);
  assert.equal(harness.elements.sliderStatusTextEl.textContent, "Yes");
  assert.equal(harness.elements.colourErrorNoteEl.textContent, "Could not save menu toggle.");

  harness.controller.dispose();
});
