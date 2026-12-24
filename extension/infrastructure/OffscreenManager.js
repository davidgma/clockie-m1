/**
 * Copyright (C) 2026 David Ma
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Purpose: OOP lifecycle manager for the MV3 offscreen document used to rasterize Nx.svg icons.
 * Main use cases:
 * - Open and reuse the hidden offscreen document safely under concurrent render requests.
 * - Close the offscreen document automatically after a short idle window to minimize background memory usage.
 * - Validate serialized RGBA pixel buffers returned via MessageBus and reconstruct browser ImageData frames.
 */

import {
  ICON_RENDER_SIZES,
  IconRenderError,
  MESSAGE_TYPES,
  normalizeHexColor,
  normalizeIconSizes,
} from "../shared.js";

const DEFAULT_OFFSCREEN_PATH = "offscreen.html";
const DEFAULT_IDLE_TIMEOUT_MS = 5000;

/**
 * Manages the MV3 offscreen DOM_PARSER document and delegates SVG rasterization over MessageBus.
 */
export class OffscreenManager {
  /**
   * @param {{
   *   messageBus: import("./MessageBus.js").MessageBus,
   *   chromeApi?: typeof chrome,
   *   documentPath?: string,
   *   idleTimeoutMs?: number,
   * }} options
   */
  constructor({
    messageBus,
    chromeApi = globalThis.chrome,
    documentPath = DEFAULT_OFFSCREEN_PATH,
    idleTimeoutMs = DEFAULT_IDLE_TIMEOUT_MS,
  }) {
    this._messageBus = messageBus;
    this._chrome = chromeApi;
    this._documentPath = documentPath;
    this._idleTimeoutMs = idleTimeoutMs;

    /** @type {Promise<void> | null} */
    this._lifecyclePromise = null;
    this._activeRenderCount = 0;
    /** @type {ReturnType<typeof setTimeout> | null} */
    this._idleTimer = null;
    this._disposed = false;
  }

  /**
   * Checks whether the hidden offscreen document is currently open (Chrome 116+ getContexts).
   * @returns {Promise<boolean>}
   */
  async hasDocument() {
    if (typeof this._chrome?.runtime?.getContexts !== "function") {
      return false;
    }

    const offscreenUrl = this._chrome.runtime.getURL(this._documentPath);
    const existingContexts = await this._chrome.runtime.getContexts({
      contextTypes: ["OFFSCREEN_DOCUMENT"],
      documentUrls: [offscreenUrl],
    });
    return existingContexts.length > 0;
  }

  /**
   * Cancels any scheduled idle teardown timer.
   */
  _clearIdleTimer() {
    if (this._idleTimer !== null) {
      clearTimeout(this._idleTimer);
      this._idleTimer = null;
    }
  }

  /**
   * Ensures the offscreen document exists, serializing concurrent create/close transitions.
   * @returns {Promise<void>}
   */
  async ensureDocument() {
    this._clearIdleTimer();

    if (this._lifecyclePromise) {
      try {
        await this._lifecyclePromise;
      } catch (priorError) {
        console.debug("Prior offscreen lifecycle transition ended with error:", priorError);
      }
    }

    if (await this.hasDocument()) {
      return;
    }

    const createTask = this._chrome.offscreen
      .createDocument({
        url: this._documentPath,
        reasons: ["DOM_PARSER"],
        justification:
          "Parse custom Nx.svg icon files, apply the user's chosen fill colour, and rasterize to ImageData for chrome.action.setIcon.",
      })
      .catch((error) => {
        // Older Chrome builds without getContexts() throw a benign single-document error if already open.
        if (!String(error).includes("Only a single offscreen document")) {
          throw new IconRenderError("Failed to create offscreen SVG renderer document.", {
            cause: error,
          });
        }
      });

    this._lifecyclePromise = createTask.finally(() => {
      if (this._lifecyclePromise === createTask) {
        this._lifecyclePromise = null;
      }
    });

    await this._lifecyclePromise;
  }

  /**
   * Schedules closing the offscreen document after a short period of inactivity.
   */
  _scheduleIdleClose() {
    this._clearIdleTimer();
    if (this._disposed) {
      return;
    }

    this._idleTimer = setTimeout(() => {
      this._idleTimer = null;
      if (this._activeRenderCount > 0 || this._disposed) {
        return;
      }
      void this.closeIfIdle();
    }, this._idleTimeoutMs);
  }

  /**
   * Closes the offscreen document when no renders are active.
   * @returns {Promise<void>}
   */
  async closeIfIdle() {
    if (this._activeRenderCount > 0) {
      return;
    }

    const closeTask = (async () => {
      if (this._lifecyclePromise) {
        try {
          await this._lifecyclePromise;
        } catch (priorError) {
          console.debug("Prior offscreen transition error before close:", priorError);
        }
      }
      if (this._activeRenderCount > 0) {
        return;
      }
      if (!(await this.hasDocument())) {
        return;
      }
      await this._chrome.offscreen.closeDocument();
    })().catch((error) => {
      if (!String(error).includes("No current offscreen document")) {
        console.warn("Could not close idle offscreen document:", error);
      }
    });

    this._lifecyclePromise = closeTask.finally(() => {
      if (this._lifecyclePromise === closeTask) {
        this._lifecyclePromise = null;
      }
    });

    await this._lifecyclePromise;
  }

  /**
   * Sends raw SVG markup and a target hex colour to offscreen.js, validates the returned RGBA
   * pixel buffers, and reconstructs ImageData frames ready for chrome.action.setIcon().
   *
   * @param {string} svgText
   * @param {string} rawColor
   * @param {number[]} [rawSizes]
   * @returns {Promise<Record<number, ImageData>>}
   */
  async renderSvgToImageDataMap(svgText, rawColor, rawSizes = ICON_RENDER_SIZES) {
    if (this._disposed) {
      throw new IconRenderError("Cannot render SVG icon on a disposed OffscreenManager.");
    }

    const color = normalizeHexColor(rawColor);
    const sizes = normalizeIconSizes(rawSizes);

    this._activeRenderCount++;
    try {
      await this.ensureDocument();

      const renderResult = await this._messageBus.send("offscreen", MESSAGE_TYPES.RENDER_SVG_ICON, {
        svgText,
        color,
        sizes,
      });

      if (!renderResult || !renderResult.ok || !renderResult.icons) {
        throw new IconRenderError(renderResult?.error || "Offscreen SVG rendering failed.");
      }

      /** @type {Record<number, ImageData>} */
      const imageDataMap = {};
      for (const [sizeKey, pixelArray] of Object.entries(renderResult.icons)) {
        const size = Number(sizeKey);
        const expectedLength = size * size * 4;
        if (
          !Number.isInteger(size) ||
          size <= 0 ||
          !Array.isArray(pixelArray) ||
          pixelArray.length !== expectedLength
        ) {
          throw new IconRenderError(
            `Invalid rasterized pixel buffer returned for size ${sizeKey}.`
          );
        }
        imageDataMap[size] = new ImageData(new Uint8ClampedArray(pixelArray), size, size);
      }

      return imageDataMap;
    } catch (error) {
      if (error instanceof IconRenderError) {
        throw error;
      }
      throw new IconRenderError("Failed to rasterize SVG icon via offscreen document.", {
        cause: error,
      });
    } finally {
      this._activeRenderCount = Math.max(0, this._activeRenderCount - 1);
      if (this._activeRenderCount === 0) {
        this._scheduleIdleClose();
      }
    }
  }

  /**
   * Cancels timers and closes the offscreen document if idle.
   */
  dispose() {
    this._disposed = true;
    this._clearIdleTimer();
    void this.closeIfIdle();
  }
}
