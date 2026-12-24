/**
 * Copyright (C) 2026 David Ma
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Purpose: Offscreen DOM document handler that recolours and rasterizes Nx.svg icons for the service worker.
 * Main use cases:
 * - Receive RENDER_SVG_ICON requests over MessageBus from the MV3 service worker.
 * - Parse SVG XML, apply the user's fill colour, rasterize to 16/32/48px ImageData, and return serializable RGBA arrays.
 */

import { MessageBus } from "./infrastructure/MessageBus.js";
import {
  MESSAGE_TYPES,
  parseAndColorSvg,
  rasterizeSvgElement,
} from "./shared.js";

/**
 * Parses raw SVG markup, applies the requested fill colour, rasterizes each requested
 * icon size, and converts Uint8ClampedArray buffers to plain arrays for JSON message passing.
 *
 * @param {string} svgText
 * @param {string} color
 * @param {number[]} sizes
 * @returns {Promise<Record<string, number[]>>}
 */
export async function renderSvgToSerializableIcons(svgText, color, sizes) {
  const svgElement = parseAndColorSvg(svgText, color);
  const imageDataMap = await rasterizeSvgElement(svgElement, sizes);

  /** @type {Record<string, number[]>} */
  const serializableIcons = {};
  for (const [sizeKey, frame] of Object.entries(imageDataMap)) {
    serializableIcons[sizeKey] = Array.from(frame.data);
  }
  return serializableIcons;
}

const messageBus = new MessageBus();

messageBus.on("offscreen", MESSAGE_TYPES.RENDER_SVG_ICON, async (message) => {
  const icons = await renderSvgToSerializableIcons(
    message.svgText,
    message.color,
    message.sizes
  );
  return { ok: true, icons };
});

// Clean up the runtime listener when Chrome closes the idle offscreen document.
if (typeof globalThis.addEventListener === "function") {
  globalThis.addEventListener(
    "pagehide",
    () => {
      messageBus.dispose();
    },
    { once: true }
  );
}
