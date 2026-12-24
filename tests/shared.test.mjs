/**
 * Purpose: Automated Node unit tests for single-source versioning, manifest invariants,
 * typed Error subclasses, and pure colour/minute helper functions.
 * Main use cases:
 * - Guarantee `extension/manifest.json` stays synchronized with `APP_VERSION` and 4-part MV3 mapping.
 * - Guarantee the pinned RSA-2048 public key preserves the permanent Chrome Extension ID.
 * - Validate boundary input parsers and custom error classes without launching a browser.
 */

import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import test from "node:test";

import {
  APP_VERSION,
  CHROME_MANIFEST_VERSION,
  DEFAULT_ICON_COLOR,
  ExtensionContextInvalidatedError,
  ExtensionError,
  formatToolbarTitle,
  getMinuteInfo,
  ICON_RENDER_SIZES,
  IconRenderError,
  isContextInvalidatedError,
  makeIconCacheKey,
  MessagingError,
  normalizeHexColor,
  normalizeIconSizes,
  parseHexColor,
  StorageError,
  toChromeNumericVersion,
  ValidationError,
} from "../extension/shared.js";

const EXPECTED_EXTENSION_ID = "kkmoamhhecacclkpfeflfmegoklfcchf";

test("toChromeNumericVersion maps major.XYZ into 4-part MV3 numeric format", () => {
  assert.equal(toChromeNumericVersion("3.051"), "3.0.5.1");
  assert.equal(toChromeNumericVersion("3.261"), "3.2.6.1");
  assert.equal(toChromeNumericVersion("3.000"), "3.0.0.0");
  assert.equal(toChromeNumericVersion("12.999"), "12.9.9.9");
});

test("toChromeNumericVersion rejects malformed version strings with ValidationError", () => {
  for (const invalid of ["", "3.05", "3.1000", "v3.051", "3.0.5.1", "65536.001", null]) {
    assert.throws(
      () => toChromeNumericVersion(/** @type {any} */ (invalid)),
      (err) => err instanceof ValidationError
    );
  }
});

test("manifest.json stays synchronized with APP_VERSION and pinned Extension ID", () => {
  const manifest = JSON.parse(fs.readFileSync("extension/manifest.json", "utf8"));

  assert.equal(manifest.version_name, APP_VERSION);
  assert.equal(manifest.version, CHROME_MANIFEST_VERSION);
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.background?.type, "module");

  // Verify the pinned SPKI DER public key derives the exact permanent Extension ID.
  const derBytes = Buffer.from(manifest.key, "base64");
  const digest = crypto.createHash("sha256").update(derBytes).digest();
  let derivedId = "";
  for (let i = 0; i < 16; i++) {
    derivedId += String.fromCharCode(97 + ((digest[i] >> 4) & 0x0f));
    derivedId += String.fromCharCode(97 + (digest[i] & 0x0f));
  }
  assert.equal(derivedId, EXPECTED_EXTENSION_ID);

  // Verify every icon declared in manifest.json and every minute tens-digit SVG (0-5) exists on disk.
  for (const iconPath of Object.values(manifest.icons || {})) {
    assert.ok(
      fs.existsSync(`extension/${iconPath}`),
      `Manifest icon '${iconPath}' must exist under extension/`
    );
  }
  for (let digit = 0; digit <= 5; digit++) {
    assert.ok(
      fs.existsSync(`extension/assets/N${digit}.svg`),
      `Minute digit SVG 'extension/assets/N${digit}.svg' must exist`
    );
  }
  for (const scriptEntry of manifest.content_scripts || []) {
    for (const jsPath of scriptEntry.js || []) {
      assert.ok(
        fs.existsSync(`extension/${jsPath}`),
        `Content script '${jsPath}' must exist under extension/`
      );
    }
  }

  // Verify GPL-3.0-or-later license metadata and verbatim LICENSE file exist at repo root.
  const pkg = JSON.parse(fs.readFileSync("package.json", "utf8"));
  assert.equal(pkg.license, "GPL-3.0-or-later");
  const licenseText = fs.readFileSync("LICENSE", "utf8");
  assert.ok(licenseText.includes("GNU GENERAL PUBLIC LICENSE"));
  assert.ok(licenseText.includes("Version 3, 29 June 2007"));
});

test("parseHexColor and normalizeHexColor validate 6-digit and optional 3-digit hex codes", () => {
  assert.equal(parseHexColor("#2563eb"), "#2563EB");
  assert.equal(parseHexColor("16a34a"), "#16A34A");
  assert.equal(parseHexColor("#0f8", false), null);
  assert.equal(parseHexColor("#0f8", true), "#00FF88");
  assert.equal(parseHexColor("not-a-color", true), null);

  assert.equal(normalizeHexColor("#16a34a"), "#16A34A");
  assert.equal(normalizeHexColor("invalid"), DEFAULT_ICON_COLOR);
});

test("normalizeIconSizes filters invalid dimensions safely", () => {
  assert.deepEqual(normalizeIconSizes([16, 32, -5, 999, 48.5]), [16, 32]);
  assert.deepEqual(normalizeIconSizes([]), ICON_RENDER_SIZES);
  assert.deepEqual(normalizeIconSizes(null), ICON_RENDER_SIZES);
});

test("minute formatting and icon cache key helpers produce canonical output", () => {
  const earlyMinute = new Date(2026, 0, 1, 9, 7, 0);
  const lateMinute = new Date(2026, 0, 1, 9, 42, 0);

  assert.deepEqual(getMinuteInfo(earlyMinute), { paddedMinute: "07", firstDigit: "0" });
  assert.deepEqual(getMinuteInfo(lateMinute), { paddedMinute: "42", firstDigit: "4" });
  assert.equal(
    formatToolbarTitle(earlyMinute),
    "Clockie m1 + Tab Focus Extender — :07 (Digit 0)"
  );
  assert.equal(makeIconCacheKey("4", "#2563eb"), "4:#2563EB");
});

test("typed Error subclasses preserve inheritance, names, causes, and context invalidation checks", () => {
  const rootCause = new Error("Underlying failure");
  const errors = [
    new ValidationError("bad input", { cause: rootCause }),
    new StorageError("quota exceeded", { cause: rootCause }),
    new MessagingError("channel closed", { cause: rootCause }),
    new IconRenderError("svg parse failed", { cause: rootCause }),
    new ExtensionContextInvalidatedError("reloaded", { cause: rootCause }),
  ];

  for (const err of errors) {
    assert.ok(err instanceof Error);
    assert.ok(err instanceof ExtensionError);
    assert.equal(err.cause, rootCause);
    assert.notEqual(err.name, "Error");
  }

  assert.equal(isContextInvalidatedError(new Error("Extension context invalidated.")), true);
  assert.equal(isContextInvalidatedError(new Error("Network error")), false);
});
