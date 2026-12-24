/**
 * Copyright (C) 2026 David Ma
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Purpose: OOP infrastructure service that validates and serves the versioned Bash deployment script.
 * Main use cases:
 * - Validate the bundled scripts/deploy-clockie-m1.sh content against single-source metadata constants.
 * - Create a Unix-LF shell script Blob, trigger browser download as `deploy-<targetDirectory>_v<scriptVersion>.sh`,
 *   and track/revoke temporary Blob object URLs via revokePendingUrls() and dispose().
 */

import {
  buildDeployScriptFilename,
  DEPLOY_SCRIPT_VERSION,
  DEPLOY_TARGET_DIRECTORY,
  DeployScriptError,
  validateDeployScript,
  ZIP_BASE_NAME,
  type DeployScriptMetadata,
  type IDeployScriptService,
} from '../shared/extensionDomain';

const OBJECT_URL_REVOKE_DELAY_MS = 5000;

export interface DeployScriptServiceOptions {
  scriptContent: string;
  expectedMetadata?: DeployScriptMetadata;
  objectUrlRevokeDelayMs?: number;
}

/**
 * Single-responsibility service for downloading the validated Bash deployment script.
 */
export class DeployScriptService implements IDeployScriptService {
  public readonly scriptVersion: string;
  public readonly targetDirectory: string;
  public readonly zipBaseName: string;
  public readonly scriptFilename: string;

  private readonly _scriptContent: string;
  private readonly _revokeDelayMs: number;
  private readonly _pendingRevocations = new Map<ReturnType<typeof setTimeout>, string>();
  private _disposed = false;

  constructor(options: DeployScriptServiceOptions) {
    const expected = options.expectedMetadata ?? {
      scriptVersion: DEPLOY_SCRIPT_VERSION,
      targetDirectory: DEPLOY_TARGET_DIRECTORY,
      zipBaseName: ZIP_BASE_NAME,
    };

    const validated = validateDeployScript(options.scriptContent, expected);
    this._scriptContent = options.scriptContent;
    this.scriptVersion = validated.scriptVersion;
    this.targetDirectory = validated.targetDirectory;
    this.zipBaseName = validated.zipBaseName;
    this.scriptFilename = buildDeployScriptFilename(
      validated.targetDirectory,
      validated.scriptVersion
    );
    this._revokeDelayMs = options.objectUrlRevokeDelayMs ?? OBJECT_URL_REVOKE_DELAY_MS;
  }

  /**
   * Constructs a UTF-8 Unix-LF Blob for the validated Bash deployment script.
   */
  buildScriptBlob(): Blob {
    if (this._disposed) {
      throw new DeployScriptError('Cannot build deployment script Blob after service disposal.');
    }
    return new Blob([this._scriptContent], {type: 'text/x-shellscript;charset=utf-8'});
  }

  /**
   * Triggers a browser file download of `deploy-<targetDirectory>_v<scriptVersion>.sh`
   * with tracked object-URL cleanup.
   */
  downloadScript(): void {
    const scriptBlob = this.buildScriptBlob();
    const downloadUrl = URL.createObjectURL(scriptBlob);

    const anchor = document.createElement('a');
    anchor.href = downloadUrl;
    anchor.download = this.scriptFilename;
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
   * Clears pending revocation timers and revokes active Blob URLs without permanently
   * disabling the service (safe for React StrictMode remounts and bfcache pagehide).
   */
  revokePendingUrls(): void {
    for (const [timerId, objectUrl] of this._pendingRevocations.entries()) {
      clearTimeout(timerId);
      URL.revokeObjectURL(objectUrl);
    }
    this._pendingRevocations.clear();
  }

  /**
   * Permanently disposes the service and revokes any active Blob object URLs.
   */
  dispose(): void {
    if (this._disposed) {
      return;
    }
    this._disposed = true;
    this.revokePendingUrls();
  }
}
