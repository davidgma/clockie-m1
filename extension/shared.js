/**
 * Copyright (C) 2026 David Ma
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Purpose: Shared constants, colour/minute helpers, and DOM SVG-to-ImageData rasterizer for the extension.
 * Main use cases:
 * - Provide one shared configuration, hex validation, and minute-formatting layer across service worker, offscreen, and popup.
 * - Re-export the single-source version module and typed Error hierarchy for all extension modules.
 * - Parse and rasterize recoloured Nx.svg assets in DOM-capable contexts (offscreen and popup).
 */

import { IconRenderError, ValidationError } from "./shared/errors.js";

export {
  ExtensionContextInvalidatedError,
  ExtensionError,
  IconRenderError,
  isContextInvalidatedError,
  MessagingError,
  StorageError,
  ValidationError,
} from "./shared/errors.js";

export {
  APP_VERSION,
  CHROME_MANIFEST_VERSION,
  toChromeNumericVersion,
} from "./shared/version.js";

export const EXTENSION_NAME = "Clockie m1 + Tab Focus Extender";

// Single source of truth for the extension's static SVG/PNG asset directory.
export const ASSET_BASE_PATH = "assets/";

// Storage keys shared between the background service worker, popup/options UI, and content scripts.
export const STORAGE_KEYS = {
  ICON_COLOR: "iconColor",
  CONTEXT_MENU_ENABLED: "contextMenuEnabled",
  ALIGN_GEMINI_ENTER_KEYS: "alignGeminiEnterKeys",
};

// Default preferences applied on first install or when stored values are invalid.
export const DEFAULT_ICON_COLOR = "#FF0000";
export const DEFAULT_CONTEXT_MENU_ENABLED = true;
export const DEFAULT_ALIGN_GEMINI_ENTER_KEYS = false;

// Pixel sizes rasterized for crisp toolbar rendering across 1x, 2x, and 3x displays.
export const ICON_RENDER_SIZES = [16, 32, 48];

// Internal runtime message types used between combined.js, offscreen.js, and popup.js.
export const MESSAGE_TYPES = {
  RENDER_SVG_ICON: "render-svg-icon",
  ICON_RENDERED_BY_POPUP: "icon-rendered-by-popup",
};

/**
 * Validates a 6-digit hex colour string (or optional 3-digit shorthand when allowShorthand is true).
 * Returns canonical uppercase "#RRGGBB", or null when invalid.
 */
export function parseHexColor(rawValue, allowShorthand = false) {
  if (typeof rawValue !== "string") {
    return null;
  }
  const trimmed = rawValue.trim();
  const withHash = trimmed.startsWith("#") ? trimmed : `#${trimmed}`;

  if (/^#[0-9a-fA-F]{6}$/.test(withHash)) {
    return withHash.toUpperCase();
  }
  if (allowShorthand && /^#[0-9a-fA-F]{3}$/.test(withHash)) {
    const [, r, g, b] = withHash;
    return `#${r}${r}${g}${g}${b}${b}`.toUpperCase();
  }
  return null;
}

/**
 * Validates and canonicalizes a 6-digit hex colour string to uppercase (e.g., "#FF0000").
 * Falls back to DEFAULT_ICON_COLOR if missing or malformed.
 */
export function normalizeHexColor(rawValue) {
  return parseHexColor(rawValue, false) || DEFAULT_ICON_COLOR;
}

/**
 * Filters requested icon sizes to valid positive integers within sensible pixel bounds.
 */
export function normalizeIconSizes(rawSizes) {
  if (!Array.isArray(rawSizes)) {
    return ICON_RENDER_SIZES;
  }
  const validSizes = rawSizes.filter(
    (size) => Number.isInteger(size) && size >= 16 && size <= 512
  );
  return validSizes.length > 0 ? validSizes : ICON_RENDER_SIZES;
}

/**
 * Returns the current minute string (zero-padded to 2 digits) and its leading tens digit ("0"-"5").
 */
export function getMinuteInfo(date = new Date()) {
  const paddedMinute = String(date.getMinutes()).padStart(2, "0");
  const firstDigit = paddedMinute.substring(0, 1);
  return { paddedMinute, firstDigit };
}

/**
 * Formats the live hover tooltip shown on the browser toolbar icon.
 */
export function formatToolbarTitle(date = new Date()) {
  const { paddedMinute, firstDigit } = getMinuteInfo(date);
  return `${EXTENSION_NAME} — :${paddedMinute} (Digit ${firstDigit})`;
}

/**
 * Builds a canonical deduplication key combining the displayed digit and fill colour.
 */
export function makeIconCacheKey(digit, rawColor) {
  return `${String(digit)}:${normalizeHexColor(rawColor)}`;
}

/**
 * DOM-only helper: parses raw SVG XML text, verifies there are no XML parse errors,
 * applies the chosen fill colour to every <path> element, and returns the root <svg> element.
 */
export function parseAndColorSvg(svgText, rawColor) {
  if (typeof svgText !== "string" || svgText.trim().length === 0) {
    throw new ValidationError("Missing or empty SVG markup.");
  }

  const color = normalizeHexColor(rawColor);
  const parser = new DOMParser();
  const svgDoc = parser.parseFromString(svgText, "image/svg+xml");

  // DOMParser reports invalid XML via a <parsererror> element rather than throwing an exception.
  if (svgDoc.querySelector("parsererror")) {
    throw new IconRenderError("Failed to parse SVG markup: malformed XML.");
  }

  const svgElement = svgDoc.documentElement;
  const paths = svgElement.querySelectorAll("path");
  for (const path of paths) {
    path.setAttribute("fill", color);
  }

  return svgElement;
}

/**
 * DOM-only helper: rasterizes an SVG DOM element into a map of pixel size -> ImageData
 * using an in-memory <img> + <canvas> pipeline so SVG filters like <feDropShadow> are preserved.
 */
export async function rasterizeSvgElement(svgElement, rawSizes = ICON_RENDER_SIZES) {
  if (!svgElement) {
    throw new ValidationError("Cannot rasterize an empty SVG element.");
  }

  const sizes = normalizeIconSizes(rawSizes);
  const serializedSvg = new XMLSerializer().serializeToString(svgElement);
  const svgDataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(serializedSvg)}`;

  const image = await new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new IconRenderError("Failed to decode recoloured SVG image."));
    img.src = svgDataUrl;
  });

  // Ensure the decoded bitmap is ready before drawing to the canvas when supported.
  if (typeof image.decode === "function") {
    try {
      await image.decode();
    } catch (decodeError) {
      // Chromium occasionally rejects decode() on inline SVG data URLs even after onload succeeds.
      console.debug("SVG image.decode() fell back to onload bitmap:", decodeError);
    }
  }

  const imageDataMap = {};
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d", { willReadFrequently: true });

  if (!context) {
    throw new IconRenderError("Could not acquire 2D canvas context.");
  }

  for (const size of sizes) {
    canvas.width = size;
    canvas.height = size;
    context.clearRect(0, 0, size, size);
    // Resetting canvas width/height resets context state, so apply high-quality smoothing per size.
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = "high";
    context.drawImage(image, 0, 0, size, size);
    imageDataMap[size] = context.getImageData(0, 0, size, size);
  }

  return imageDataMap;
}
