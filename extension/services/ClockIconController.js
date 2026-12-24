/**
 * Copyright (C) 2026 David Ma
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Purpose: OOP controller for the minute-digit SVG toolbar icon, hover tooltip, and 1-minute alarm schedule.
 * Main use cases:
 * - Schedule and drift-correct the repeating 1-minute chrome.alarms tick.
 * - Fetch the active N{digit}.svg file, delegate rasterization to OffscreenManager, and update chrome.action.
 * - Coordinate live popup colour updates via MessageBus so popup picks never trigger redundant offscreen renders.
 */

import {
  ASSET_BASE_PATH,
  formatToolbarTitle,
  getMinuteInfo,
  ICON_RENDER_SIZES,
  IconRenderError,
  makeIconCacheKey,
  MESSAGE_TYPES,
  normalizeHexColor,
} from "../shared.js";

export const MINUTE_ALARM_NAME = "clockie-minute-tick";
// Small post-boundary offset (ms) so slightly early OS timers do not wake at :59.9xx.
const MINUTE_BOUNDARY_OFFSET_MS = 500;

/**
 * Coordinates minute-aligned toolbar icon updates and tooltip refreshes.
 * Note: Because MV3 service workers terminate when idle, `_lastRenderedIconKey` and
 * `_inFlightIconKey` are strictly non-authoritative optimization caches; authoritative
 * colour state is always hydrated from PreferencesStore.
 */
export class ClockIconController {
  /**
   * @param {{
   *   preferencesStore: import("../infrastructure/PreferencesStore.js").PreferencesStore,
   *   offscreenManager: import("../infrastructure/OffscreenManager.js").OffscreenManager,
   *   messageBus: import("../infrastructure/MessageBus.js").MessageBus,
   *   chromeApi?: typeof chrome,
   *   fetchFn?: typeof fetch,
   *   svgBasePath?: string,
   * }} options
   */
  constructor({
    preferencesStore,
    offscreenManager,
    messageBus,
    chromeApi = globalThis.chrome,
    fetchFn = globalThis.fetch.bind(globalThis),
    svgBasePath = ASSET_BASE_PATH,
  }) {
    this._preferencesStore = preferencesStore;
    this._offscreenManager = offscreenManager;
    this._messageBus = messageBus;
    this._chrome = chromeApi;
    this._fetch = fetchFn;
    this._svgBasePath = svgBasePath;

    // Monotonic sequence guard so stale async renders never overwrite newer updates.
    this._iconUpdateSequence = 0;
    /** @type {string | null} */
    this._lastRenderedIconKey = null;
    /** @type {string | null} */
    this._inFlightIconKey = null;
    this._disposed = false;

    this._unsubscribePopupNotice = this._messageBus.on(
      "background",
      MESSAGE_TYPES.ICON_RENDERED_BY_POPUP,
      (message) => this._handlePopupIconRendered(message)
    );
  }

  /**
   * Records that popup.js already rendered the toolbar icon directly, preventing
   * storage.onChanged from spinning up the offscreen document redundantly.
   * @param {{ digit?: unknown, color?: unknown }} message
   */
  _handlePopupIconRendered(message) {
    if (typeof message.digit === "string" && typeof message.color === "string") {
      this._iconUpdateSequence++;
      this._lastRenderedIconKey = makeIconCacheKey(message.digit, message.color);
      this._inFlightIconKey = null;
    }
    return { ok: true };
  }

  /**
   * Updates the browser toolbar hover tooltip with the current minute and displayed digit.
   * @param {Date} [date]
   * @returns {Promise<void>}
   */
  async updateToolbarTitle(date = new Date()) {
    try {
      await this._chrome.action.setTitle({ title: formatToolbarTitle(date) });
    } catch (error) {
      console.warn("Could not update toolbar tooltip title:", error);
    }
  }

  /**
   * Loads N{firstDigit}.svg, renders it with the user's colour, and sets chrome.action's icon.
   *
   * @param {string} [overrideColor] Optional colour already known by the caller (skips storage read).
   * @param {{ force?: boolean, now?: Date }} [options]
   * @returns {Promise<void>}
   */
  async updateIcon(overrideColor, options = {}) {
    if (this._disposed) {
      return;
    }

    const { force = false, now = new Date() } = options;
    /** @type {string | null} */
    let requestedKey = null;

    try {
      // Keep the hover tooltip fresh on every wake-up or 1-minute tick even if the digit stayed the same.
      void this.updateToolbarTitle(now);

      const resolvedColor =
        typeof overrideColor === "string" && overrideColor.trim().length > 0
          ? normalizeHexColor(overrideColor)
          : (await this._preferencesStore.load()).iconColor;

      const { firstDigit } = getMinuteInfo(now);
      requestedKey = makeIconCacheKey(firstDigit, resolvedColor);

      if (
        !force &&
        (requestedKey === this._lastRenderedIconKey || requestedKey === this._inFlightIconKey)
      ) {
        return;
      }

      const sequenceToken = ++this._iconUpdateSequence;
      this._inFlightIconKey = requestedKey;

      const svgPath = `${this._svgBasePath}N${firstDigit}.svg`;
      const svgUrl = this._chrome.runtime.getURL(svgPath);
      const response = await this._fetch(svgUrl);
      if (!response.ok) {
        throw new IconRenderError(`Failed to fetch ${svgPath} (HTTP ${response.status}).`);
      }
      const svgText = await response.text();

      const imageDataMap = await this._offscreenManager.renderSvgToImageDataMap(
        svgText,
        resolvedColor,
        ICON_RENDER_SIZES
      );

      // Discard stale frames if a newer update or live popup render happened while awaiting.
      if (sequenceToken !== this._iconUpdateSequence || this._disposed) {
        return;
      }

      await this._chrome.action.setIcon({ imageData: imageDataMap });

      if (sequenceToken === this._iconUpdateSequence) {
        this._lastRenderedIconKey = requestedKey;
      }
    } catch (error) {
      console.error("Failed to update Clockie SVG toolbar icon:", error);
    } finally {
      if (requestedKey !== null && this._inFlightIconKey === requestedKey) {
        this._inFlightIconKey = null;
      }
    }
  }

  /**
   * Schedules a single repeating alarm aligned just past the start of the next whole minute.
   * @param {Date} [now]
   * @returns {Promise<void>}
   */
  async scheduleMinuteAlarm(now = new Date()) {
    const currentMinute = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate(),
      now.getHours(),
      now.getMinutes(),
      0,
      0
    );
    const nextWholeMinuteMs = currentMinute.valueOf() + 60 * 1000 + MINUTE_BOUNDARY_OFFSET_MS;

    await this._chrome.alarms.clear(MINUTE_ALARM_NAME);
    this._chrome.alarms.create(MINUTE_ALARM_NAME, {
      when: nextWholeMinuteMs,
      periodInMinutes: 1,
    });
  }

  /**
   * Restores the repeating minute alarm if it was missing when the service worker woke up.
   * @returns {Promise<void>}
   */
  async ensureMinuteAlarm() {
    try {
      const existingAlarm = await this._chrome.alarms.get(MINUTE_ALARM_NAME);
      if (!existingAlarm) {
        await this.scheduleMinuteAlarm();
      }
    } catch (error) {
      console.error("Failed to verify minute alarm:", error);
    }
  }

  /**
   * Handles chrome.alarms.onAlarm ticks and realigns the schedule if system sleep caused drift.
   * @param {chrome.alarms.Alarm} alarm
   * @param {Date} [now]
   */
  handleAlarm(alarm, now = new Date()) {
    if (!alarm || alarm.name !== MINUTE_ALARM_NAME || this._disposed) {
      return;
    }

    void this.updateIcon(undefined, { now });

    const currentSecond = now.getSeconds();
    if (currentSecond > 5 && currentSecond < 55) {
      void this.scheduleMinuteAlarm(now);
    }
  }

  /**
   * Detaches MessageBus listeners registered by this controller.
   */
  dispose() {
    if (this._disposed) {
      return;
    }
    this._disposed = true;
    this._unsubscribePopupNotice();
  }
}
