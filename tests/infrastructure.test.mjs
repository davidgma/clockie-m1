/**
 * Purpose: Node unit tests for Stage 2 OOP infrastructure adapters and background service controllers.
 * Main use cases:
 * - Verify MessageBus routing, sender validation, async replies, error wrapping, and dispose() cleanup.
 * - Verify PreferencesStore defaults, validation errors, storage subscriptions, and dispose() cleanup.
 * - Verify OffscreenManager document lifecycle and RGBA pixel buffer validation.
 * - Verify ClockIconController popup deduplication and alarm drift realignment.
 * - Verify ContextMenuController URL boundary validation, serialized sync, and tab-creation fallback.
 */

import assert from "node:assert/strict";
import test from "node:test";

import { MessageBus } from "../extension/infrastructure/MessageBus.js";
import { OffscreenManager } from "../extension/infrastructure/OffscreenManager.js";
import { PreferencesStore } from "../extension/infrastructure/PreferencesStore.js";
import {
  ClockIconController,
  MINUTE_ALARM_NAME,
} from "../extension/services/ClockIconController.js";
import {
  CONTEXT_MENU_ID,
  ContextMenuController,
  validateLinkUrl,
} from "../extension/services/ContextMenuController.js";
import {
  DEFAULT_ALIGN_GEMINI_ENTER_KEYS,
  DEFAULT_CONTEXT_MENU_ENABLED,
  DEFAULT_ICON_COLOR,
  ExtensionContextInvalidatedError,
  IconRenderError,
  MESSAGE_TYPES,
  MessagingError,
  STORAGE_KEYS,
  StorageError,
  ValidationError,
} from "../extension/shared.js";

/**
 * Builds a minimal in-memory fake of the Chrome extension APIs used by background modules.
 */
function createFakeChrome() {
  const onMessageListeners = new Set();
  const onStorageChangedListeners = new Set();
  const localData = {};
  const alarms = new Map();
  const menuLog = [];
  const tabsCreated = [];
  const actionCalls = { setIcon: [], setTitle: [] };
  let offscreenOpen = false;
  let createDocumentCalls = 0;
  let closeDocumentCalls = 0;

  const chromeApi = {
    runtime: {
      id: "kkmoamhhecacclkpfeflfmegoklfcchf",
      lastError: null,
      getURL: (path) => `chrome-extension://kkmoamhhecacclkpfeflfmegoklfcchf/${path}`,
      getContexts: async ({ documentUrls }) =>
        offscreenOpen ? [{ documentUrl: documentUrls[0] }] : [],
      sendMessage: async (message) => {
        for (const listener of onMessageListeners) {
          let settled = false;
          let responseValue;
          const keepOpen = listener(
            message,
            { id: chromeApi.runtime.id },
            (resp) => {
              settled = true;
              responseValue = resp;
            }
          );
          if (settled) {
            return responseValue;
          }
          if (keepOpen) {
            return await new Promise((resolve) => {
              listener(message, { id: chromeApi.runtime.id }, resolve);
            });
          }
        }
        return undefined;
      },
      onMessage: {
        addListener: (fn) => onMessageListeners.add(fn),
        removeListener: (fn) => onMessageListeners.delete(fn),
      },
    },
    storage: {
      local: {
        get: async (keys) => {
          if (Array.isArray(keys)) {
            const out = {};
            for (const key of keys) {
              if (Object.prototype.hasOwnProperty.call(localData, key)) {
                out[key] = localData[key];
              }
            }
            return out;
          }
          if (keys && typeof keys === "object") {
            const out = { ...keys };
            for (const key of Object.keys(keys)) {
              if (Object.prototype.hasOwnProperty.call(localData, key)) {
                out[key] = localData[key];
              }
            }
            return out;
          }
          return { ...localData };
        },
        set: async (updates) => {
          const changes = {};
          for (const [key, newValue] of Object.entries(updates)) {
            const oldValue = localData[key];
            localData[key] = newValue;
            changes[key] = { oldValue, newValue };
          }
          for (const listener of onStorageChangedListeners) {
            listener(changes, "local");
          }
        },
      },
      onChanged: {
        addListener: (fn) => onStorageChangedListeners.add(fn),
        removeListener: (fn) => onStorageChangedListeners.delete(fn),
      },
    },
    offscreen: {
      createDocument: async () => {
        createDocumentCalls++;
        offscreenOpen = true;
      },
      closeDocument: async () => {
        closeDocumentCalls++;
        offscreenOpen = false;
      },
    },
    action: {
      setIcon: async (details) => {
        actionCalls.setIcon.push(details);
      },
      setTitle: async (details) => {
        actionCalls.setTitle.push(details);
      },
    },
    alarms: {
      get: async (name) => alarms.get(name),
      clear: async (name) => alarms.delete(name),
      create: (name, info) => {
        alarms.set(name, { name, ...info });
      },
    },
    contextMenus: {
      removeAll: (cb) => {
        menuLog.push({ op: "removeAll" });
        cb?.();
      },
      create: (props, cb) => {
        menuLog.push({ op: "create", props });
        cb?.();
      },
    },
    tabs: {
      create: async (props) => {
        tabsCreated.push(props);
        return { id: tabsCreated.length, ...props };
      },
    },
  };

  return {
    chromeApi,
    localData,
    alarms,
    menuLog,
    tabsCreated,
    actionCalls,
    onMessageListeners,
    onStorageChangedListeners,
    getOffscreenStats: () => ({ offscreenOpen, createDocumentCalls, closeDocumentCalls }),
  };
}

test("MessageBus routes matching messages, filters foreign senders, and cleans up on dispose()", async () => {
  const { chromeApi, onMessageListeners } = createFakeChrome();
  const bus = new MessageBus(chromeApi);

  const received = [];
  const unsubscribe = bus.on("background", "ping", async (msg) => {
    received.push(msg.value);
    return { ok: true, echoed: msg.value };
  });

  assert.equal(onMessageListeners.size, 1);

  // Foreign extension sender must be ignored.
  const [rawListener] = onMessageListeners;
  let foreignResponded = false;
  const keepOpenForeign = rawListener(
    { target: "background", type: "ping", value: "evil" },
    { id: "other-extension-id" },
    () => {
      foreignResponded = true;
    }
  );
  assert.equal(keepOpenForeign, false);
  assert.equal(foreignResponded, false);
  assert.deepEqual(received, []);

  // Valid async request/reply via send().
  const reply = await new Promise((resolve) => {
    const keepOpen = rawListener(
      { target: "background", type: "ping", value: 42 },
      { id: chromeApi.runtime.id },
      resolve
    );
    assert.equal(keepOpen, true);
  });
  assert.deepEqual(reply, { ok: true, echoed: 42 });

  unsubscribe();
  bus.dispose();
  assert.equal(onMessageListeners.size, 0);

  await assert.rejects(() => bus.send("background", "ping"), MessagingError);
});

test("MessageBus maps invalidated context errors to ExtensionContextInvalidatedError", async () => {
  const { chromeApi } = createFakeChrome();
  chromeApi.runtime.sendMessage = async () => {
    throw new Error("Extension context invalidated.");
  };
  const bus = new MessageBus(chromeApi);

  await assert.rejects(
    () => bus.send("offscreen", MESSAGE_TYPES.RENDER_SVG_ICON, {}),
    ExtensionContextInvalidatedError
  );
  bus.dispose();
});

test("PreferencesStore ensures defaults minimally, validates writes, and notifies local subscribers", async () => {
  const { chromeApi, onStorageChangedListeners } = createFakeChrome();
  const store = new PreferencesStore(chromeApi);

  let setCalls = 0;
  const originalSet = chromeApi.storage.local.set;
  chromeApi.storage.local.set = async (updates) => {
    setCalls++;
    return originalSet(updates);
  };

  // First ensureDefaults writes missing keys once.
  const initial = await store.ensureDefaults();
  assert.deepEqual(initial, {
    iconColor: DEFAULT_ICON_COLOR,
    contextMenuEnabled: DEFAULT_CONTEXT_MENU_ENABLED,
    alignGeminiEnterKeys: DEFAULT_ALIGN_GEMINI_ENTER_KEYS,
  });
  assert.equal(setCalls, 1);

  // Second ensureDefaults sees valid keys and performs zero writes.
  await store.ensureDefaults();
  assert.equal(setCalls, 1);

  // Validation errors on invalid writes.
  await assert.rejects(() => store.saveColor("not-a-hex"), ValidationError);
  await assert.rejects(() => store.saveContextMenuEnabled("yes"), ValidationError);
  await assert.rejects(() => store.saveAlignGeminiEnterKeys("yes"), ValidationError);

  // Subscription delivers normalized changes and ignores non-local areas.
  const events = [];
  const unsubscribe = store.subscribe((changes) => events.push(changes));
  await store.saveColor("#0057e7");
  await store.saveContextMenuEnabled(false);
  await store.saveAlignGeminiEnterKeys(true);

  const [rawStorageListener] = onStorageChangedListeners;
  rawStorageListener({ [STORAGE_KEYS.ICON_COLOR]: { newValue: "#00FF00" } }, "sync");

  assert.deepEqual(events, [
    { iconColor: "#0057E7" },
    { contextMenuEnabled: false },
    { alignGeminiEnterKeys: true },
  ]);

  unsubscribe();
  store.dispose();
  assert.equal(onStorageChangedListeners.size, 0);
  assert.throws(() => store.subscribe(() => {}), StorageError);
});

test("OffscreenManager opens/reuses document, validates RGBA buffers, and closes when idle", async () => {
  const { chromeApi, getOffscreenStats } = createFakeChrome();
  const bus = new MessageBus(chromeApi);
  const manager = new OffscreenManager({
    messageBus: bus,
    chromeApi,
    idleTimeoutMs: 15,
  });

  // Polyfill browser ImageData in Node for pixel buffer reconstruction check.
  const OriginalImageData = globalThis.ImageData;
  globalThis.ImageData = class FakeImageData {
    constructor(data, width, height) {
      this.data = data;
      this.width = width;
      this.height = height;
    }
  };

  try {
    // Valid 16x16 RGBA response.
    const validPixels = new Array(16 * 16 * 4).fill(255);
    chromeApi.runtime.sendMessage = async () => ({
      ok: true,
      icons: { 16: validPixels },
    });

    const frames = await manager.renderSvgToImageDataMap("<svg/>", "#00ff00", [16]);
    assert.equal(frames[16].width, 16);
    assert.equal(frames[16].data.length, 16 * 16 * 4);
    assert.equal(getOffscreenStats().createDocumentCalls, 1);

    // Malformed pixel buffer length must throw IconRenderError.
    chromeApi.runtime.sendMessage = async () => ({
      ok: true,
      icons: { 16: [1, 2, 3] },
    });
    await assert.rejects(
      () => manager.renderSvgToImageDataMap("<svg/>", "#00ff00", [16]),
      IconRenderError
    );

    // Wait for idle timer to close the offscreen document.
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.equal(getOffscreenStats().offscreenOpen, false);
    assert.equal(getOffscreenStats().closeDocumentCalls, 1);
  } finally {
    manager.dispose();
    bus.dispose();
    globalThis.ImageData = OriginalImageData;
  }
});

test("ClockIconController skips redundant renders after ICON_RENDERED_BY_POPUP and realigns drifted alarms", async () => {
  const { chromeApi, alarms, actionCalls, onMessageListeners } = createFakeChrome();
  const bus = new MessageBus(chromeApi);
  const store = new PreferencesStore(chromeApi);

  let offscreenRenderCalls = 0;
  const fakeOffscreenManager = {
    renderSvgToImageDataMap: async () => {
      offscreenRenderCalls++;
      return { 16: { width: 16, height: 16 } };
    },
  };
  const fakeFetch = async () => ({
    ok: true,
    status: 200,
    text: async () => "<svg><path fill='#000'/></svg>",
  });

  const controller = new ClockIconController({
    preferencesStore: store,
    offscreenManager: fakeOffscreenManager,
    messageBus: bus,
    chromeApi,
    fetchFn: fakeFetch,
  });

  // Simulate popup.js notifying background that digit "3" in "#1B5E20" is already rendered.
  const [rawListener] = onMessageListeners;
  let popupAck;
  rawListener(
    {
      target: "background",
      type: MESSAGE_TYPES.ICON_RENDERED_BY_POPUP,
      digit: "3",
      color: "#1B5E20",
    },
    { id: chromeApi.runtime.id },
    (resp) => {
      popupAck = resp;
    }
  );
  assert.deepEqual(popupAck, { ok: true });

  // Storage echo for the exact same digit (minute :34) and colour must NOT call offscreen renderer.
  const minute34 = new Date(2026, 11, 21, 12, 34, 2, 0);
  await controller.updateIcon("#1B5E20", { now: minute34 });
  assert.equal(offscreenRenderCalls, 0);
  assert.equal(actionCalls.setIcon.length, 0);
  assert.equal(actionCalls.setTitle.length, 1);

  // Changing digit (minute :40) triggers a real render.
  const minute40 = new Date(2026, 11, 21, 12, 40, 2, 0);
  await controller.updateIcon("#1B5E20", { now: minute40 });
  assert.equal(offscreenRenderCalls, 1);
  assert.equal(actionCalls.setIcon.length, 1);

  // Alarm firing mid-minute (:25) triggers drift realignment.
  const driftedTime = new Date(2026, 11, 21, 12, 40, 25, 0);
  controller.handleAlarm({ name: MINUTE_ALARM_NAME }, driftedTime);
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.ok(alarms.has(MINUTE_ALARM_NAME));

  controller.dispose();
  store.dispose();
  bus.dispose();
});

test("ContextMenuController validates URLs, serializes sync toggles, and falls back on tab creation errors", async () => {
  const { chromeApi, menuLog, tabsCreated } = createFakeChrome();
  const controller = new ContextMenuController({ chromeApi });

  assert.equal(validateLinkUrl("https://example.com/path"), "https://example.com/path");
  assert.equal(validateLinkUrl("not a url"), null);
  assert.equal(validateLinkUrl(""), null);

  await Promise.all([controller.sync(true), controller.sync(false)]);
  assert.deepEqual(
    menuLog.map((entry) => entry.op),
    ["removeAll", "create", "removeAll"]
  );

  // Contextual click places active tab adjacent to source tab in same window.
  await controller.handleClick(
    { menuItemId: CONTEXT_MENU_ID, linkUrl: "https://example.com/docs" },
    { id: 9, windowId: 2, index: 4 }
  );
  assert.deepEqual(tabsCreated[0], {
    url: "https://example.com/docs",
    active: true,
    windowId: 2,
    index: 5,
    openerTabId: 9,
  });

  // Fallback retry when contextual tabs.create rejects.
  let attempts = 0;
  chromeApi.tabs.create = async (props) => {
    attempts++;
    if (attempts === 1) {
      throw new Error("Source tab closed");
    }
    tabsCreated.push(props);
    return { id: 99, ...props };
  };
  await controller.handleClick(
    { menuItemId: CONTEXT_MENU_ID, linkUrl: "https://example.com/retry" },
    { id: 10, windowId: 2, index: 1 }
  );
  assert.equal(attempts, 2);
  assert.deepEqual(tabsCreated[1], {
    url: "https://example.com/retry",
    active: true,
  });

  controller.dispose();
});
