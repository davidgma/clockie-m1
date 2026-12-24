/**
 * Copyright (C) 2026 David Ma
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Purpose: Typed custom Error hierarchy for the Clockie m1 + Tab Focus Extender extension.
 * Main use cases:
 * - Distinguish validation, storage, messaging, SVG rendering, and invalidated-context failures.
 * - Attach underlying native errors via the standard `cause` option for clear diagnostics.
 */

/**
 * Base error class for all extension-specific failures.
 */
export class ExtensionError extends Error {
  /**
   * @param {string} message Human-readable error description.
   * @param {{ cause?: unknown }} [options] Optional error cause metadata.
   */
  constructor(message, options) {
    super(message, options);
    this.name = new.target.name;
  }
}

/**
 * Thrown when external or user input fails boundary validation (e.g., malformed hex colours,
 * invalid version strings, or unexpected IPC message payloads).
 */
export class ValidationError extends ExtensionError {}

/**
 * Thrown when reading from or writing to chrome.storage fails.
 */
export class StorageError extends ExtensionError {}

/**
 * Thrown when chrome.runtime messaging fails or receives an invalid response.
 */
export class MessagingError extends ExtensionError {}

/**
 * Thrown when fetching, parsing, or rasterizing an Nx.svg icon fails.
 */
export class IconRenderError extends ExtensionError {}

/**
 * Thrown when an extension API call fails because the extension was reloaded or disabled
 * while a page or worker still held a reference to chrome.runtime.
 */
export class ExtensionContextInvalidatedError extends ExtensionError {}

/**
 * Detects Chrome's standard "Extension context invalidated" runtime error message.
 * @param {unknown} error
 * @returns {boolean}
 */
export function isContextInvalidatedError(error) {
  const message = error instanceof Error ? error.message : String(error ?? "");
  return message.includes("Extension context invalidated");
}
