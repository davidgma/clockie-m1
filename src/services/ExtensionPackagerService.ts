/**
 * Copyright (C) 2026 David Ma
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Purpose: OOP infrastructure service that derives extension identity and packages extension files into a ZIP archive.
 * Main use cases:
 * - Derive the permanent Chrome Extension ID and OAuth redirect URI via Web Crypto SHA-256.
 * - Fetch bundled binary PNG assets with bounded concurrency, compress all extension files via JSZip,
 *   trigger a browser download, and track/revoke temporary object URLs cleanly on dispose().
 */

import JSZip from 'jszip';
import {
  buildExtensionZipFilename,
  decodeBase64ToBytes,
  deriveExtensionIdFromSha256,
  IdentityError,
  PackagingError,
  parseExtensionManifest,
  resolveExtensionVersion,
  type ExtensionBundleManifest,
  type ExtensionIdentity,
  type IExtensionPackagerService,
} from '../shared/extensionDomain';

const MAX_CONCURRENT_ASSET_FETCHES = 4;
const OBJECT_URL_REVOKE_DELAY_MS = 5000;

export interface ExtensionPackagerOptions {
  textFiles: Record<string, string>;
  binaryFiles: Record<string, string>;
  fetchFn?: typeof fetch;
  subtleCrypto?: SubtleCrypto;
  objectUrlRevokeDelayMs?: number;
}

/**
 * Packages the Manifest V3 Chrome extension into a downloadable ZIP and computes its pinned identity.
 */
export class ExtensionPackagerService implements IExtensionPackagerService {
  public readonly version: string;
  public readonly zipFilename: string;

  private readonly _textFiles: Record<string, string>;
  private readonly _binaryFiles: Record<string, string>;
  private readonly _manifest: ExtensionBundleManifest;
  private readonly _fetch: typeof fetch;
  private readonly _subtleCrypto: SubtleCrypto | undefined;
  private readonly _revokeDelayMs: number;
  private readonly _pendingRevocations = new Map<ReturnType<typeof setTimeout>, string>();
  private _disposed = false;

  constructor(options: ExtensionPackagerOptions) {
    this._textFiles = {...options.textFiles};
    this._binaryFiles = {...options.binaryFiles};
    this._manifest = parseExtensionManifest(this._textFiles['manifest.json']);
    this.version = resolveExtensionVersion(this._manifest);
    this.zipFilename = buildExtensionZipFilename(this.version);
    this._fetch = options.fetchFn ?? globalThis.fetch.bind(globalThis);
    this._subtleCrypto = options.subtleCrypto ?? globalThis.crypto?.subtle;
    this._revokeDelayMs = options.objectUrlRevokeDelayMs ?? OBJECT_URL_REVOKE_DELAY_MS;
  }

  /**
   * Computes the deterministic Chrome Extension ID and OAuth redirect URI from manifest.json's "key".
   */
  async computeIdentity(): Promise<ExtensionIdentity> {
    if (!this._subtleCrypto) {
      throw new IdentityError(
        'Web Crypto SubtleCrypto API is unavailable (requires a secure HTTPS or localhost context).'
      );
    }

    const spkiDerBytes = decodeBase64ToBytes(this._manifest.key);
    try {
      const sha256Buffer = await this._subtleCrypto.digest('SHA-256', spkiDerBytes);
      return deriveExtensionIdFromSha256(new Uint8Array(sha256Buffer));
    } catch (error) {
      if (error instanceof IdentityError) {
        throw error;
      }
      throw new IdentityError('Failed to hash extension public key with SHA-256.', {cause: error});
    }
  }

  /**
   * Fetches binary PNG assets in bounded concurrent batches and builds the compressed ZIP Blob.
   */
  async buildZipBlob(): Promise<Blob> {
    if (this._disposed) {
      throw new PackagingError('Cannot package extension ZIP after service disposal.');
    }

    const zip = new JSZip();

    for (const [fileName, fileContent] of Object.entries(this._textFiles)) {
      zip.file(fileName, fileContent);
    }

    const binaryEntries = Object.entries(this._binaryFiles);
    for (let start = 0; start < binaryEntries.length; start += MAX_CONCURRENT_ASSET_FETCHES) {
      const batch = binaryEntries.slice(start, start + MAX_CONCURRENT_ASSET_FETCHES);
      await Promise.all(
        batch.map(async ([fileName, assetUrl]) => {
          const response = await this._fetch(assetUrl);
          if (!response.ok) {
            throw new PackagingError(
              `Failed to load extension icon asset ${fileName} (HTTP ${response.status}).`
            );
          }
          const buffer = await response.arrayBuffer();
          zip.file(fileName, buffer);
        })
      );
    }

    try {
      return await zip.generateAsync({
        type: 'blob',
        compression: 'DEFLATE',
        compressionOptions: {level: 9},
      });
    } catch (error) {
      throw new PackagingError('Failed to compress extension archive.', {cause: error});
    }
  }

  /**
   * Builds the extension ZIP Blob and triggers a browser file download with tracked object-URL cleanup.
   */
  async downloadZip(): Promise<void> {
    const zipBlob = await this.buildZipBlob();
    if (this._disposed) {
      return;
    }

    const downloadUrl = URL.createObjectURL(zipBlob);
    const anchor = document.createElement('a');
    anchor.href = downloadUrl;
    anchor.download = this.zipFilename;
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);

    const timerId = setTimeout(() => {
      this._pendingRevocations.delete(timerId);
      URL.revokeObjectURL(downloadUrl);
    }, this._revokeDelayMs);
    this._pendingRevocations.set(timerId, downloadUrl);
  }

  /**
   * Clears pending revocation timers and revokes any active download object URLs without
   * permanently disabling the service (safe for React StrictMode remounts and bfcache pagehide).
   */
  revokePendingUrls(): void {
    for (const [timerId, objectUrl] of this._pendingRevocations.entries()) {
      clearTimeout(timerId);
      URL.revokeObjectURL(objectUrl);
    }
    this._pendingRevocations.clear();
  }

  /**
   * Permanently disposes the service and immediately revokes any lingering download object URLs.
   */
  dispose(): void {
    if (this._disposed) {
      return;
    }
    this._disposed = true;
    this.revokePendingUrls();
  }
}
