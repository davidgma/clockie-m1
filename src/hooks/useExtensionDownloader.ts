/**
 * Copyright (C) 2026 David Ma
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Purpose: Thin React lifecycle hook bridging AppServices (packager, deployScript, clipboard) into UI.
 * Main use cases:
 * - Compute the permanent Extension ID and OAuth redirect URI on mount with cancellation safety.
 * - Coordinate ZIP download state, deploy script download state, clipboard feedback timers, and errors.
 */

import {useCallback, useEffect, useRef, useState} from 'react';
import {useAppServices} from '../services/appServices';
import type {CopyField} from '../shared/extensionDomain';

const COPY_FEEDBACK_DURATION_MS = 1800;

export interface ExtensionDownloaderState {
  version: string;
  zipFilename: string;
  scriptVersion: string;
  scriptFilename: string;
  extensionId: string;
  oauthRedirectUri: string;
  identityReady: boolean;
  isPackaging: boolean;
  downloaded: boolean;
  scriptDownloaded: boolean;
  copiedField: CopyField | null;
  errorMessage: string | null;
  copyField: (field: CopyField, value: string) => Promise<void>;
  downloadZip: () => Promise<void>;
  downloadDeployScript: () => void;
}

/**
 * React glue hook connecting UI components to ExtensionPackagerService, DeployScriptService, and ClipboardService.
 */
export function useExtensionDownloader(): ExtensionDownloaderState {
  const {packager, deployScript, clipboard} = useAppServices();

  const [isPackaging, setIsPackaging] = useState(false);
  const [downloaded, setDownloaded] = useState(false);
  const [scriptDownloaded, setScriptDownloaded] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [extensionId, setExtensionId] = useState('Computing...');
  const [oauthRedirectUri, setOauthRedirectUri] = useState('Computing...');
  const [identityReady, setIdentityReady] = useState(false);
  const [copiedField, setCopiedField] = useState<CopyField | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    let active = true;

    packager
      .computeIdentity()
      .then((identity) => {
        if (!active) {
          return;
        }
        setExtensionId(identity.extensionId);
        setOauthRedirectUri(identity.oauthRedirectUri);
        setIdentityReady(true);
      })
      .catch((error: unknown) => {
        if (!active) {
          return;
        }
        setExtensionId('Unavailable');
        setOauthRedirectUri('Unavailable');
        setIdentityReady(false);
        setErrorMessage(
          error instanceof Error ? error.message : 'Failed to compute Extension ID.'
        );
      });

    return () => {
      active = false;
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
    };
  }, [packager]);

  const copyField = useCallback(
    async (field: CopyField, value: string) => {
      if (!identityReady) {
        return;
      }
      try {
        await clipboard.copyText(value);
        setErrorMessage(null);
        setCopiedField(field);
        if (copyTimerRef.current !== null) {
          clearTimeout(copyTimerRef.current);
        }
        copyTimerRef.current = setTimeout(() => {
          setCopiedField(null);
          copyTimerRef.current = null;
        }, COPY_FEEDBACK_DURATION_MS);
      } catch (error: unknown) {
        setErrorMessage(
          error instanceof Error
            ? error.message
            : 'Clipboard access was blocked by the browser. Select and copy the text directly.'
        );
      }
    },
    [clipboard, identityReady]
  );

  const downloadZip = useCallback(async () => {
    setIsPackaging(true);
    setErrorMessage(null);
    try {
      await packager.downloadZip();
      setDownloaded(true);
    } catch (error: unknown) {
      setErrorMessage(
        error instanceof Error ? error.message : 'Failed to package extension zip.'
      );
    } finally {
      setIsPackaging(false);
    }
  }, [packager]);

  const downloadDeployScript = useCallback(() => {
    setErrorMessage(null);
    try {
      deployScript.downloadScript();
      setScriptDownloaded(true);
    } catch (error: unknown) {
      setErrorMessage(
        error instanceof Error ? error.message : 'Failed to download deployment script.'
      );
    }
  }, [deployScript]);

  return {
    version: packager.version,
    zipFilename: packager.zipFilename,
    scriptVersion: deployScript.scriptVersion,
    scriptFilename: deployScript.scriptFilename,
    extensionId,
    oauthRedirectUri,
    identityReady,
    isPackaging,
    downloaded,
    scriptDownloaded,
    copiedField,
    errorMessage,
    copyField,
    downloadZip,
    downloadDeployScript,
  };
}
