/**
 * Copyright (C) 2026 David Ma
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Purpose: OOP infrastructure adapter around the browser Clipboard API.
 * Main use cases:
 * - Copy the Extension ID or OAuth redirect URI safely with boundary validation and typed ClipboardError reporting.
 */

import {ClipboardError, type IClipboardService} from '../shared/extensionDomain';

export interface ClipboardLike {
  writeText(text: string): Promise<void>;
}

/**
 * Single-responsibility wrapper over navigator.clipboard.writeText().
 */
export class ClipboardService implements IClipboardService {
  private readonly _clipboard: ClipboardLike | undefined;

  constructor(clipboard: ClipboardLike | undefined = globalThis.navigator?.clipboard) {
    this._clipboard = clipboard;
  }

  async copyText(text: string): Promise<void> {
    if (typeof text !== 'string' || text.length === 0) {
      throw new ClipboardError('Nothing to copy to the clipboard.');
    }

    if (!this._clipboard || typeof this._clipboard.writeText !== 'function') {
      throw new ClipboardError(
        'Clipboard access is unavailable in this browser context. Select and copy the text directly.'
      );
    }

    try {
      await this._clipboard.writeText(text);
    } catch (error) {
      throw new ClipboardError(
        'Clipboard access was blocked by the browser. Select and copy the text directly.',
        {cause: error}
      );
    }
  }

  dispose(): void {
    // No persistent listeners or timers to release.
  }
}
