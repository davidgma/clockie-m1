/**
 * Purpose: Automated Node sandbox unit tests for extension/content/gemini-enter-keys.js.
 * Main use cases:
 * - Verify default-off behaviour and immediate live activation via chrome.storage.onChanged.
 * - Verify generic editable/ARIA prompt detection while excluding modals, search landmarks, and single-line inputs.
 * - Verify plain Enter inserts a newline via execCommand (with guarded Shift+Enter fallback) and <textarea> setRangeText.
 * - Verify Ctrl+Enter / Cmd+Enter dispatches synthetic plain Enter first, falls back to container-scoped Send button, and ignores repeat.
 * - Verify Shift+Enter, IME composition (isComposing / keyCode 229), and pagehide disposal.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import vm from "node:vm";

const CONTENT_SCRIPT_SOURCE = fs.readFileSync("extension/content/gemini-enter-keys.js", "utf8");

/**
 * Minimal KeyboardEvent stand-in for Node VM testing of capture-phase key handling.
 */
class FakeKeyboardEvent extends Event {
  constructor(type, init = {}) {
    super(type, { bubbles: Boolean(init.bubbles), cancelable: Boolean(init.cancelable) });
    this.key = init.key ?? "";
    this.code = init.code ?? "";
    this.keyCode = init.keyCode ?? 0;
    this.which = init.which ?? 0;
    this.shiftKey = Boolean(init.shiftKey);
    this.ctrlKey = Boolean(init.ctrlKey);
    this.metaKey = Boolean(init.metaKey);
    this.altKey = Boolean(init.altKey);
    this.isComposing = Boolean(init.isComposing);
    this.repeat = Boolean(init.repeat);
    this.propagationStopped = false;
    this.immediatePropagationStopped = false;
    this._path = [];
  }

  stopPropagation() {
    this.propagationStopped = true;
  }

  stopImmediatePropagation() {
    this.propagationStopped = true;
    this.immediatePropagationStopped = true;
  }

  composedPath() {
    return this._path;
  }
}

/**
 * Creates a fake DOM element supporting closest(), getAttribute(), parentElement, and EventTarget dispatch.
 */
function createFakePromptElement({
  tagName = "DIV",
  matchesPromptSelector = true,
  insideExcludedContainer = false,
  ariaMultiline = null,
  value = "",
  parentElement = null,
} = {}) {
  const target = new EventTarget();
  target.tagName = tagName;
  target.value = value;
  target.selectionStart = value.length;
  target.selectionEnd = value.length;
  target.parentElement = parentElement;
  target.dispatchedEvents = [];
  target.getAttribute = (name) => (name === "aria-multiline" ? ariaMultiline : null);
  target.closest = (selector) => {
    assert.ok(typeof selector === "string" && selector.length > 0);
    if (selector.includes("mat-dialog-container") || selector.includes('[role="dialog"]')) {
      return insideExcludedContainer ? {} : null;
    }
    return matchesPromptSelector ? target : null;
  };
  target.setRangeText = (replacement, start, end) => {
    target.value = `${target.value.slice(0, start)}${replacement}${target.value.slice(end)}`;
    target.selectionStart = start + replacement.length;
    target.selectionEnd = start + replacement.length;
  };
  const originalDispatch = target.dispatchEvent.bind(target);
  target.dispatchEvent = (evt) => {
    target.dispatchedEvents.push(evt);
    return originalDispatch(evt);
  };
  return target;
}

/**
 * Evaluates extension/content/gemini-enter-keys.js inside an isolated Node VM sandbox.
 */
async function createGeminiSandbox({
  initialEnabled = false,
  execCommandResult = true,
  sendButtons = [],
} = {}) {
  const storageListeners = new Set();
  const execCommands = [];
  const win = new EventTarget();
  win.KeyboardEvent = FakeKeyboardEvent;
  win.InputEvent = class FakeInputEvent extends Event {
    constructor(type, init = {}) {
      super(type, { bubbles: Boolean(init.bubbles) });
      this.inputType = init.inputType ?? "";
    }
  };
  win.getComputedStyle = () => ({ display: "inline-flex", visibility: "visible" });

  const doc = {
    execCommand: (cmd) => {
      execCommands.push(cmd);
      return execCommandResult;
    },
    querySelectorAll: (selector) =>
      sendButtons.filter((btn) => btn.selectors.includes(selector)),
  };

  const chromeApi = {
    storage: {
      local: {
        get: async (defaults) => ({ ...defaults, alignGeminiEnterKeys: initialEnabled }),
      },
      onChanged: {
        addListener: (fn) => storageListeners.add(fn),
        removeListener: (fn) => storageListeners.delete(fn),
      },
    },
  };

  const sandbox = {
    window: win,
    document: doc,
    chrome: chromeApi,
    Event,
    KeyboardEvent: FakeKeyboardEvent,
    InputEvent: win.InputEvent,
    AbortController,
    console,
  };
  sandbox.globalThis = sandbox;

  vm.runInNewContext(CONTENT_SCRIPT_SOURCE, sandbox, {
    filename: "extension/content/gemini-enter-keys.js",
  });

  // Allow the async storage.local.get hydration inside init() to resolve.
  await new Promise((resolve) => setTimeout(resolve, 10));

  function emitKeyDown(target, init) {
    const event = new FakeKeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
    Object.defineProperty(event, "target", { value: target, enumerable: true });
    event._path = [target, win];
    win.dispatchEvent(event);
    return event;
  }

  function setToggleLive(enabled, areaName = "local") {
    for (const listener of storageListeners) {
      listener({ alignGeminiEnterKeys: { newValue: enabled } }, areaName);
    }
  }

  return {
    win,
    doc,
    execCommands,
    storageListeners,
    emitKeyDown,
    setToggleLive,
  };
}

test("gemini-enter-keys does nothing when disabled and activates live via chrome.storage.onChanged", async () => {
  const sandbox = await createGeminiSandbox({ initialEnabled: false });
  const promptEl = createFakePromptElement();

  // Disabled -> plain Enter passes through untouched.
  const ignored = sandbox.emitKeyDown(promptEl, { key: "Enter" });
  assert.equal(ignored.defaultPrevented, false);
  assert.equal(sandbox.execCommands.length, 0);

  // Sync area change must be ignored (settings live in local).
  sandbox.setToggleLive(true, "sync");
  const stillIgnored = sandbox.emitKeyDown(promptEl, { key: "Enter" });
  assert.equal(stillIgnored.defaultPrevented, false);

  // Local toggle switches on immediately without reloading the tab.
  sandbox.setToggleLive(true, "local");
  const intercepted = sandbox.emitKeyDown(promptEl, { key: "Enter" });
  assert.equal(intercepted.defaultPrevented, true);
  assert.equal(intercepted.immediatePropagationStopped, true);
  assert.deepEqual(sandbox.execCommands, ["insertLineBreak"]);
});

test("gemini-enter-keys falls back to guarded synthetic Shift+Enter when execCommand fails, and supports <textarea>", async () => {
  const sandbox = await createGeminiSandbox({ initialEnabled: true, execCommandResult: false });

  // Contenteditable fallback -> synthetic Shift+Enter dispatched without infinite recursion.
  const richPrompt = createFakePromptElement({ tagName: "DIV" });
  const event = sandbox.emitKeyDown(richPrompt, { key: "Enter" });
  assert.equal(event.defaultPrevented, true);
  assert.equal(richPrompt.dispatchedEvents.length, 1);
  assert.equal(richPrompt.dispatchedEvents[0].key, "Enter");
  assert.equal(richPrompt.dispatchedEvents[0].shiftKey, true);

  // Plain <textarea> -> inserts newline via setRangeText and dispatches bubbling input event.
  const textareaPrompt = createFakePromptElement({ tagName: "TEXTAREA", value: "Hello" });
  const taEvent = sandbox.emitKeyDown(textareaPrompt, { key: "Enter" });
  assert.equal(taEvent.defaultPrevented, true);
  assert.equal(textareaPrompt.value, "Hello\n");
  assert.equal(textareaPrompt.dispatchedEvents.length, 1);
  assert.equal(textareaPrompt.dispatchedEvents[0].type, "input");
});

test("gemini-enter-keys tries synthetic plain Enter first on Ctrl/Cmd+Enter and falls back to container-scoped Send button", async () => {
  let docButtonClicks = 0;
  let localButtonClicks = 0;

  const disabledButton = {
    selectors: ['button[aria-label*="send" i]'],
    disabled: true,
    hidden: false,
    getAttribute: () => "true",
    click: () => {
      throw new Error("Disabled button must not be clicked");
    },
  };
  const docButton = {
    selectors: ['button[aria-label*="send" i]'],
    disabled: false,
    hidden: false,
    getAttribute: () => null,
    click: () => {
      docButtonClicks++;
    },
  };
  const localContainerButton = {
    selectors: ['button[aria-label*="submit" i]'],
    disabled: false,
    hidden: false,
    getAttribute: () => null,
    click: () => {
      localButtonClicks++;
    },
  };

  const sandbox = await createGeminiSandbox({
    initialEnabled: true,
    sendButtons: [disabledButton, docButton],
  });

  // Case 1: Editor handles the synthetic plain Enter via preventDefault() -> Send button is NOT clicked.
  const handledPrompt = createFakePromptElement();
  handledPrompt.addEventListener("keydown", (evt) => {
    if (evt.key === "Enter" && !evt.shiftKey) {
      evt.preventDefault();
    }
  });
  const handledEvt = sandbox.emitKeyDown(handledPrompt, { key: "Enter", ctrlKey: true });
  assert.equal(handledEvt.defaultPrevented, true);
  assert.equal(handledPrompt.dispatchedEvents.length, 1);
  assert.equal(handledPrompt.dispatchedEvents[0].key, "Enter");
  assert.equal(handledPrompt.dispatchedEvents[0].shiftKey, false);
  assert.equal(docButtonClicks, 0);

  // Case 2: Synthetic plain Enter is NOT consumed -> container-scoped enabled button wins over document button.
  const composerContainer = {
    parentElement: null,
    querySelectorAll: (selector) =>
      [disabledButton, localContainerButton].filter((btn) => btn.selectors.includes(selector)),
  };
  const fallbackPrompt = createFakePromptElement({ parentElement: composerContainer });

  const ctrlEvt = sandbox.emitKeyDown(fallbackPrompt, { key: "Enter", ctrlKey: true });
  assert.equal(ctrlEvt.defaultPrevented, true);
  assert.equal(localButtonClicks, 1);
  assert.equal(docButtonClicks, 0);

  // Meta+Enter (macOS Cmd+Enter) also triggers fallback click cleanly.
  const metaEvt = sandbox.emitKeyDown(fallbackPrompt, { key: "Enter", metaKey: true });
  assert.equal(metaEvt.defaultPrevented, true);
  assert.equal(localButtonClicks, 2);

  // Auto-repeated Ctrl+Enter is prevented and does NOT double-send.
  const repeatEvt = sandbox.emitKeyDown(fallbackPrompt, {
    key: "Enter",
    ctrlKey: true,
    repeat: true,
  });
  assert.equal(repeatEvt.defaultPrevented, true);
  assert.equal(localButtonClicks, 2);
});

test("gemini-enter-keys excludes dialogs, single-line inputs, Shift+Enter, and IME composition, and cleans up on pagehide", async () => {
  const sandbox = await createGeminiSandbox({ initialEnabled: true });
  const promptEl = createFakePromptElement();
  const dialogInput = createFakePromptElement({ insideExcludedContainer: true });
  const singleLineInput = createFakePromptElement({ tagName: "INPUT" });
  const singleLineTextbox = createFakePromptElement({ ariaMultiline: "false" });
  const nonEditable = createFakePromptElement({ matchesPromptSelector: false });

  // Shift+Enter untouched.
  assert.equal(sandbox.emitKeyDown(promptEl, { key: "Enter", shiftKey: true }).defaultPrevented, false);

  // IME composition untouched (isComposing and keyCode 229).
  assert.equal(sandbox.emitKeyDown(promptEl, { key: "Enter", isComposing: true }).defaultPrevented, false);
  assert.equal(sandbox.emitKeyDown(promptEl, { key: "Enter", keyCode: 229 }).defaultPrevented, false);

  // Modals/dialogs, single-line inputs, single-line textboxes, and non-editable elements untouched.
  assert.equal(sandbox.emitKeyDown(dialogInput, { key: "Enter" }).defaultPrevented, false);
  assert.equal(sandbox.emitKeyDown(singleLineInput, { key: "Enter" }).defaultPrevented, false);
  assert.equal(sandbox.emitKeyDown(singleLineTextbox, { key: "Enter" }).defaultPrevented, false);
  assert.equal(sandbox.emitKeyDown(nonEditable, { key: "Enter" }).defaultPrevented, false);

  // pagehide detaches both DOM keydown and chrome.storage.onChanged listeners.
  assert.equal(sandbox.storageListeners.size, 1);
  sandbox.win.dispatchEvent(new Event("pagehide"));
  assert.equal(sandbox.storageListeners.size, 0);

  assert.equal(sandbox.emitKeyDown(promptEl, { key: "Enter" }).defaultPrevented, false);
});
