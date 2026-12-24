/**
 * Copyright (C) 2026 David Ma
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Purpose: Typed OOP wrapper around chrome.runtime messaging for extension IPC.
 * Main use cases:
 * - Send validated target/type runtime messages between service worker, offscreen, and popup contexts.
 * - Register sender-verified message handlers with automatic async response management and dispose() cleanup.
 * - Translate Chrome runtime transport/invalidation errors into typed MessagingError or ExtensionContextInvalidatedError.
 */

import {
  ExtensionContextInvalidatedError,
  isContextInvalidatedError,
  MessagingError,
  ValidationError,
} from "../shared/errors.js";

/**
 * Single-responsibility message router over chrome.runtime.sendMessage / onMessage.
 */
export class MessageBus {
  /**
   * @param {typeof chrome} [chromeApi] Injected Chrome extension API object (defaults to globalThis.chrome).
   */
  constructor(chromeApi = globalThis.chrome) {
    this._chrome = chromeApi;
    /** @type {Map<string, Set<(payload: any, sender: chrome.runtime.MessageSender) => any>>} */
    this._handlers = new Map();
    this._disposed = false;
    this._boundOnMessage = this._handleIncomingMessage.bind(this);
    this._listenerAttached = false;
  }

  /**
   * Builds the internal routing key for a (target, type) pair.
   * @param {string} target
   * @param {string} type
   * @returns {string}
   */
  _routeKey(target, type) {
    if (typeof target !== "string" || target.trim().length === 0) {
      throw new ValidationError("Message target must be a non-empty string.");
    }
    if (typeof type !== "string" || type.trim().length === 0) {
      throw new ValidationError("Message type must be a non-empty string.");
    }
    return `${target}:${type}`;
  }

  /**
   * Attaches the underlying chrome.runtime.onMessage listener lazily on first handler registration.
   */
  _ensureListenerAttached() {
    if (this._listenerAttached) {
      return;
    }
    if (!this._chrome?.runtime?.onMessage) {
      throw new MessagingError("chrome.runtime.onMessage API is unavailable.");
    }
    this._chrome.runtime.onMessage.addListener(this._boundOnMessage);
    this._listenerAttached = true;
  }

  /**
   * Sends a structured message envelope and returns the unwrapped response payload.
   *
   * @param {string} target Logical receiver context (e.g., "offscreen", "background").
   * @param {string} type Message type constant from MESSAGE_TYPES.
   * @param {Record<string, unknown>} [payload] Optional serializable payload properties.
   * @returns {Promise<any>}
   */
  async send(target, type, payload = {}) {
    if (this._disposed) {
      throw new MessagingError("Cannot send message on a disposed MessageBus.");
    }
    this._routeKey(target, type);

    if (payload !== null && (typeof payload !== "object" || Array.isArray(payload))) {
      throw new ValidationError("Message payload must be a plain object.");
    }
    if (!this._chrome?.runtime?.sendMessage) {
      throw new MessagingError("chrome.runtime.sendMessage API is unavailable.");
    }

    try {
      const response = await this._chrome.runtime.sendMessage({
        ...payload,
        target,
        type,
      });

      if (response && typeof response === "object" && response.ok === false) {
        throw new MessagingError(response.error || `Handler rejected message '${target}:${type}'.`);
      }

      return response;
    } catch (error) {
      if (error instanceof MessagingError || error instanceof ExtensionContextInvalidatedError) {
        throw error;
      }
      if (isContextInvalidatedError(error)) {
        throw new ExtensionContextInvalidatedError(
          `Extension context invalidated while sending '${target}:${type}'.`,
          { cause: error }
        );
      }
      throw new MessagingError(`Failed to send message '${target}:${type}'.`, { cause: error });
    }
  }

  /**
   * Registers a handler for messages matching the given (target, type) pair.
   * Returns an unsubscribe function so callers can detach individual routes.
   *
   * @param {string} target
   * @param {string} type
   * @param {(message: any, sender: chrome.runtime.MessageSender) => any} handler
   * @returns {() => void}
   */
  on(target, type, handler) {
    if (this._disposed) {
      throw new MessagingError("Cannot register handler on a disposed MessageBus.");
    }
    if (typeof handler !== "function") {
      throw new ValidationError("Message handler must be a function.");
    }

    const key = this._routeKey(target, type);
    this._ensureListenerAttached();

    let bucket = this._handlers.get(key);
    if (!bucket) {
      bucket = new Set();
      this._handlers.set(key, bucket);
    }
    bucket.add(handler);

    return () => {
      const existing = this._handlers.get(key);
      if (!existing) {
        return;
      }
      existing.delete(handler);
      if (existing.size === 0) {
        this._handlers.delete(key);
      }
    };
  }

  /**
   * Internal chrome.runtime.onMessage dispatcher with sender origin checks and async response support.
   *
   * @param {any} message
   * @param {chrome.runtime.MessageSender} sender
   * @param {(response?: any) => void} sendResponse
   * @returns {boolean}
   */
  _handleIncomingMessage(message, sender, sendResponse) {
    if (this._disposed) {
      return false;
    }

    // Defense-in-depth: ignore messages originating outside this extension.
    if (sender?.id && this._chrome?.runtime?.id && sender.id !== this._chrome.runtime.id) {
      return false;
    }

    if (
      !message ||
      typeof message !== "object" ||
      typeof message.target !== "string" ||
      typeof message.type !== "string"
    ) {
      return false;
    }

    const key = `${message.target}:${message.type}`;
    const bucket = this._handlers.get(key);
    if (!bucket || bucket.size === 0) {
      return false;
    }

    // Use the first registered handler as the primary responder for request/reply messages.
    const [primaryHandler] = bucket;
    try {
      const result = primaryHandler(message, sender);
      if (result && typeof result.then === "function") {
        result
          .then((resolved) => {
            sendResponse(resolved ?? { ok: true });
          })
          .catch((error) => {
            sendResponse({
              ok: false,
              error: error instanceof Error ? error.message : String(error),
            });
          });
        // Keep Chrome's message channel open until the Promise settles.
        return true;
      }

      sendResponse(result ?? { ok: true });
      return false;
    } catch (error) {
      sendResponse({
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      });
      return false;
    }
  }

  /**
   * Detaches the chrome.runtime.onMessage listener and clears all registered handlers.
   */
  dispose() {
    if (this._disposed) {
      return;
    }
    this._disposed = true;
    this._handlers.clear();

    if (this._listenerAttached && this._chrome?.runtime?.onMessage) {
      this._chrome.runtime.onMessage.removeListener(this._boundOnMessage);
      this._listenerAttached = false;
    }
  }
}
