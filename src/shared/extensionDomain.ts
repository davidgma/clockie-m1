/**
 * Copyright (C) 2026 David Ma
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Purpose: Pure TypeScript domain models, service interfaces, typed Error subclasses, and
 * manifest/identity/deploy-script validation helpers for the extension downloader SPA.
 * Main use cases:
 * - Parse and validate bundled extension manifest metadata and derive versioned ZIP filenames (`<zipBaseName>_v<APP_VERSION>.zip`).
 * - Derive the permanent 32-character Chrome Extension ID and OAuth redirect URI from SHA-256 bytes.
 * - Validate the bundled Bash deployment script metadata against the single-source version module.
 * - Define clean contracts (IExtensionPackagerService, IDeployScriptService, IClipboardService, AppServices) for DI.
 */

import {
  DEPLOY_SCRIPT_VERSION,
  DEPLOY_TARGET_DIRECTORY,
  ZIP_BASE_NAME,
} from '../../extension/shared/version.js';

export {DEPLOY_SCRIPT_VERSION, DEPLOY_TARGET_DIRECTORY, ZIP_BASE_NAME};

export type CopyField = 'extensionId' | 'oauthRedirectUri';

export interface ExtensionBundleManifest {
  version: string;
  version_name?: string;
  key: string;
}

export interface ExtensionIdentity {
  extensionId: string;
  oauthRedirectUri: string;
}

export interface DeployScriptMetadata {
  scriptVersion: string;
  targetDirectory: string;
  zipBaseName: string;
}

export interface IExtensionPackagerService {
  readonly version: string;
  readonly zipFilename: string;
  computeIdentity(): Promise<ExtensionIdentity>;
  buildZipBlob(): Promise<Blob>;
  downloadZip(): Promise<void>;
  revokePendingUrls(): void;
  dispose(): void;
}

export interface IDeployScriptService {
  readonly scriptVersion: string;
  readonly targetDirectory: string;
  readonly zipBaseName: string;
  readonly scriptFilename: string;
  buildScriptBlob(): Blob;
  downloadScript(): void;
  revokePendingUrls(): void;
  dispose(): void;
}

export interface IClipboardService {
  copyText(text: string): Promise<void>;
  dispose(): void;
}

export interface AppServices {
  packager: IExtensionPackagerService;
  deployScript: IDeployScriptService;
  clipboard: IClipboardService;
  dispose(): void;
}

interface ErrorOptions {
  cause?: unknown;
}

/**
 * Base error class for downloader SPA failure modes.
 */
export class DownloaderError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = new.target.name;
  }
}

/**
 * Thrown when bundled extension assets cannot be fetched, validated, or compressed into a ZIP.
 */
export class PackagingError extends DownloaderError {}

/**
 * Thrown when the manifest key or Web Crypto SHA-256 identity derivation fails.
 */
export class IdentityError extends DownloaderError {}

/**
 * Thrown when writing to the browser clipboard is unavailable or blocked.
 */
export class ClipboardError extends DownloaderError {}

/**
 * Thrown when the bundled Bash deployment script fails metadata, format, or lifecycle validation.
 */
export class DeployScriptError extends DownloaderError {}

/**
 * Strips the leading "../extension/" prefix from Vite glob module paths so ZIP archive entries
 * preserve relative subfolders cleanly (for example, "assets/N3-16.png" or "shared/version.js").
 */
export function buildExtensionFileMap(modules: Record<string, string>): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [modulePath, value] of Object.entries(modules)) {
    const fileName = modulePath.replace(/^.*\/extension\//, '');
    if (fileName.length > 0) {
      result[fileName] = value;
    }
  }
  return result;
}

/**
 * Parses and validates the required fields from raw extension/manifest.json text.
 */
export function parseExtensionManifest(manifestJson: string | undefined): ExtensionBundleManifest {
  if (typeof manifestJson !== 'string' || manifestJson.trim().length === 0) {
    throw new PackagingError('extension/manifest.json was not found in the extension bundle.');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(manifestJson);
  } catch (error) {
    throw new PackagingError('extension/manifest.json contains invalid JSON.', {cause: error});
  }

  if (!parsed || typeof parsed !== 'object') {
    throw new PackagingError('extension/manifest.json must be a JSON object.');
  }

  const candidate = parsed as Record<string, unknown>;
  if (typeof candidate.version !== 'string' || candidate.version.trim().length === 0) {
    throw new PackagingError('extension/manifest.json is missing a valid "version" string.');
  }
  if (typeof candidate.key !== 'string' || candidate.key.trim().length === 0) {
    throw new IdentityError('extension/manifest.json is missing its pinned public "key".');
  }

  return {
    version: candidate.version.trim(),
    version_name:
      typeof candidate.version_name === 'string' && candidate.version_name.trim().length > 0
        ? candidate.version_name.trim()
        : undefined,
    key: candidate.key.trim(),
  };
}

/**
 * Resolves the canonical human-readable version string (`version_name` preferred over 4-part numeric).
 */
export function resolveExtensionVersion(manifest: ExtensionBundleManifest): string {
  return manifest.version_name || manifest.version;
}

/**
 * Derives the versioned ZIP archive filename downloaded by the user (`<zipBaseName>_v<APP_VERSION>.zip`).
 */
export function buildExtensionZipFilename(
  version: string,
  zipBaseName: string = ZIP_BASE_NAME
): string {
  return `${zipBaseName}_v${version}.zip`;
}

/**
 * Derives the versioned Bash deployment script filename (`deploy-<targetDirectory>_v<scriptVersion>.sh`).
 */
export function buildDeployScriptFilename(
  targetDirectory: string = DEPLOY_TARGET_DIRECTORY,
  scriptVersion: string = DEPLOY_SCRIPT_VERSION
): string {
  return `deploy-${targetDirectory}_v${scriptVersion}.sh`;
}

/**
 * Extracts `DEPLOY_SCRIPT_VERSION`, `targetDirectory`, and `zipBaseName` assignments from a Bash script.
 */
export function parseDeployScriptMetadata(scriptContent: string): DeployScriptMetadata {
  if (typeof scriptContent !== 'string' || scriptContent.trim().length === 0) {
    throw new DeployScriptError('Deployment script content is empty.');
  }

  const extractVar = (varName: string): string => {
    const match = new RegExp(`^${varName}=["']([^"'\\r\\n]+)["']\\s*$`, 'm').exec(scriptContent);
    if (!match) {
      throw new DeployScriptError(
        `Deployment script is missing a valid '${varName}' assignment.`
      );
    }
    return match[1].trim();
  };

  return {
    scriptVersion: extractVar('DEPLOY_SCRIPT_VERSION'),
    targetDirectory: extractVar('targetDirectory'),
    zipBaseName: extractVar('zipBaseName'),
  };
}

/**
 * Validates that the bundled Bash deployment script uses Unix LF line endings, starts with
 * `#!/usr/bin/env bash`, and matches the single-source metadata constants.
 */
export function validateDeployScript(
  scriptContent: string,
  expected: DeployScriptMetadata = {
    scriptVersion: DEPLOY_SCRIPT_VERSION,
    targetDirectory: DEPLOY_TARGET_DIRECTORY,
    zipBaseName: ZIP_BASE_NAME,
  }
): DeployScriptMetadata {
  if (typeof scriptContent !== 'string' || !scriptContent.startsWith('#!/usr/bin/env bash\n')) {
    throw new DeployScriptError(
      'Deployment script must start with "#!/usr/bin/env bash" and use Unix LF line endings.'
    );
  }
  if (scriptContent.includes('\r')) {
    throw new DeployScriptError('Deployment script must use Unix LF line endings (no CRLF).');
  }

  const parsed = parseDeployScriptMetadata(scriptContent);

  if (parsed.scriptVersion !== expected.scriptVersion) {
    throw new DeployScriptError(
      `Deploy script version mismatch: script has '${parsed.scriptVersion}', expected '${expected.scriptVersion}'.`
    );
  }
  if (parsed.targetDirectory !== expected.targetDirectory) {
    throw new DeployScriptError(
      `Deploy script targetDirectory mismatch: script has '${parsed.targetDirectory}', expected '${expected.targetDirectory}'.`
    );
  }
  if (parsed.zipBaseName !== expected.zipBaseName) {
    throw new DeployScriptError(
      `Deploy script zipBaseName mismatch: script has '${parsed.zipBaseName}', expected '${expected.zipBaseName}'.`
    );
  }

  return parsed;
}

/**
 * Decodes a Base64 string (such as a manifest SPKI DER `"key"`) into raw bytes.
 */
export function decodeBase64ToBytes(base64: string): Uint8Array<ArrayBuffer> {
  if (typeof base64 !== 'string' || base64.trim().length === 0) {
    throw new IdentityError('Cannot decode an empty Base64 public key.');
  }

  try {
    const binaryString = atob(base64.trim());
    const buffer = new ArrayBuffer(binaryString.length);
    const bytes = new Uint8Array(buffer);
    for (let i = 0; i < binaryString.length; i++) {
      bytes[i] = binaryString.charCodeAt(i);
    }
    return bytes;
  } catch (error) {
    throw new IdentityError('Failed to decode Base64 SPKI DER public key.', {cause: error});
  }
}

/**
 * Maps a SHA-256 digest of a Chrome extension's SPKI DER public key into Chromium's deterministic
 * 32-character Extension ID (first 16 bytes -> 32 nibbles shifted into 'a'..'p') and OAuth redirect URI.
 */
export function deriveExtensionIdFromSha256(hashBytes: Uint8Array): ExtensionIdentity {
  if (!(hashBytes instanceof Uint8Array) || hashBytes.length < 16) {
    throw new IdentityError('Expected at least 16 SHA-256 digest bytes to derive Extension ID.');
  }

  let extensionId = '';
  for (let i = 0; i < 16; i++) {
    const highNibble = (hashBytes[i] >> 4) & 0x0f;
    const lowNibble = hashBytes[i] & 0x0f;
    extensionId += String.fromCharCode(97 + highNibble);
    extensionId += String.fromCharCode(97 + lowNibble);
  }

  return {
    extensionId,
    oauthRedirectUri: `https://${extensionId}.chromiumapp.org/`,
  };
}
