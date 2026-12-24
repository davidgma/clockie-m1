/**
 * Copyright (C) 2026 David Ma
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Purpose: Single source of truth for the extension version, Chrome MV3 4-part version mapping,
 * and deployment packaging metadata shared across the extension, SPA, and Bash deploy script.
 * Main use cases:
 * - Maintain one canonical `major.XYZ` version constant (`APP_VERSION`) incremented by +0.001 per code turn.
 * - Deterministically map `major.XYZ` (e.g., `3.056`) to Chrome's 4-part numeric `manifest.json`
 *   `"version"` (`3.0.5.6`) while keeping `"version_name"` as `3.056`.
 * - Define canonical deployment constants (`DEPLOY_SCRIPT_VERSION`, `DEPLOY_TARGET_DIRECTORY`, `ZIP_BASE_NAME`).
 */

import { ValidationError } from "./errors.js";

/**
 * Canonical display version (incremented by +0.001 on every turn that changes code).
 */
export const APP_VERSION = "3.059";

/**
 * Canonical deployment script version and packaging identifiers.
 */
export const DEPLOY_SCRIPT_VERSION = "1.000";
export const DEPLOY_TARGET_DIRECTORY = "clockie-m1";
export const ZIP_BASE_NAME = "clockie-m1";

/**
 * Converts a `major.XYZ` version string (3-digit minor, 000–999) into Chrome's
 * 4-part numeric manifest version (`major.X.Y.Z`) so leading zeros never violate
 * Chrome's manifest parser while remaining strictly monotonic across +0.001 bumps.
 *
 * @param {string} versionName
 * @returns {string}
 */
export function toChromeNumericVersion(versionName) {
  if (typeof versionName !== "string") {
    throw new ValidationError("Version must be a string in 'major.XYZ' format.");
  }

  const match = /^(\d+)\.(\d)(\d)(\d)$/.exec(versionName.trim());
  if (!match) {
    throw new ValidationError(
      `Invalid version '${versionName}'. Expected 'major.XYZ' with exactly 3 minor digits (e.g., '3.056').`
    );
  }

  const [, majorText, d1, d2, d3] = match;
  const major = Number.parseInt(majorText, 10);
  if (!Number.isInteger(major) || major < 0 || major > 65535) {
    throw new ValidationError(`Major version '${majorText}' is outside Chrome's 0–65535 range.`);
  }

  return `${major}.${Number(d1)}.${Number(d2)}.${Number(d3)}`;
}

/**
 * Derived 4-part numeric Chrome MV3 manifest `"version"` corresponding to `APP_VERSION`.
 */
export const CHROME_MANIFEST_VERSION = toChromeNumericVersion(APP_VERSION);
