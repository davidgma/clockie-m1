/**
 * Copyright (C) 2026 David Ma
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Purpose: Pure declarative React UI for downloading the packaged MV3 Chrome extension ZIP
 * and its companion versioned Bash deployment script.
 * Main use cases:
 * - Display the current extension version, permanent Chrome Extension ID, and OAuth redirect URI with Copy buttons.
 * - Trigger extension ZIP packaging/download and versioned Bash deploy script download with accessible status feedback.
 */

import {Check, Copy, Download, Terminal} from 'lucide-react';
import {useExtensionDownloader} from './hooks/useExtensionDownloader';
import type {CopyField} from './shared/extensionDomain';

interface IdentityCopyRowProps {
  label: string;
  field: CopyField;
  value: string;
  disabled: boolean;
  copied: boolean;
  onCopy: (field: CopyField, value: string) => void;
}

function IdentityCopyRow({
  label,
  field,
  value,
  disabled,
  copied,
  onCopy,
}: IdentityCopyRowProps) {
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold text-slate-700">{label}</span>
        <button
          type="button"
          onClick={() => onCopy(field, value)}
          disabled={disabled}
          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-50 text-slate-700 text-xs font-medium cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
        >
          {copied ? (
            <>
              <Check className="w-3 h-3 text-green-600" />
              <span className="text-green-700">Copied</span>
            </>
          ) : (
            <>
              <Copy className="w-3 h-3" />
              <span>Copy</span>
            </>
          )}
        </button>
      </div>
      <code className="block px-3 py-2 rounded-xl bg-slate-50 border border-slate-200 text-slate-900 text-xs font-mono break-all">
        {value}
      </code>
    </div>
  );
}

export default function App() {
  const {
    version,
    zipFilename,
    scriptVersion,
    scriptFilename,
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
  } = useExtensionDownloader();

  return (
    <main className="min-h-screen bg-slate-50 text-slate-900 flex items-center justify-center p-6">
      <section className="w-full max-w-md bg-white border border-slate-200 rounded-2xl shadow-sm p-7 space-y-5">
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-3">
            <h1 className="text-xl font-bold text-slate-900">
              Clockie m1 + Tab Focus Extender
            </h1>
            <span className="shrink-0 px-2.5 py-1 rounded-md bg-blue-50 border border-blue-200 text-blue-700 text-xs font-semibold tabular-nums">
              Version {version}
            </span>
          </div>

          <div className="space-y-2.5">
            <IdentityCopyRow
              label="Extension ID"
              field="extensionId"
              value={extensionId}
              disabled={!identityReady}
              copied={copiedField === 'extensionId'}
              onCopy={(field, value) => void copyField(field, value)}
            />
            <IdentityCopyRow
              label="OAuth redirect URI"
              field="oauthRedirectUri"
              value={oauthRedirectUri}
              disabled={!identityReady}
              copied={copiedField === 'oauthRedirectUri'}
              onCopy={(field, value) => void copyField(field, value)}
            />
          </div>
        </div>

        <div className="space-y-2.5">
          <button
            type="button"
            onClick={() => void downloadZip()}
            disabled={isPackaging}
            className="w-full inline-flex items-center justify-center gap-2.5 px-5 py-3 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 text-white font-semibold text-sm transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
          >
            {downloaded ? (
              <Check className="w-4 h-4 text-green-200" />
            ) : (
              <Download className="w-4 h-4" />
            )}
            <span>{isPackaging ? 'Packaging zip...' : 'Download .zip'}</span>
          </button>

          <button
            type="button"
            onClick={downloadDeployScript}
            className="w-full inline-flex items-center justify-center gap-2.5 px-5 py-3 rounded-xl bg-green-600 hover:bg-green-700 text-white font-semibold text-sm transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-green-600"
          >
            {scriptDownloaded ? (
              <Check className="w-4 h-4 text-green-100" />
            ) : (
              <Terminal className="w-4 h-4" />
            )}
            <span>Download deploy script (v{scriptVersion})</span>
          </button>
        </div>

        {downloaded && (
          <p
            role="status"
            aria-live="polite"
            className="text-xs text-green-700 bg-green-50 border border-green-200 rounded-lg px-3 py-2"
          >
            Downloaded {zipFilename}. Run the deployment script or unzip the archive and load the
            folder in chrome://extensions with Developer mode enabled.
          </p>
        )}

        {scriptDownloaded && (
          <p
            role="status"
            aria-live="polite"
            className="text-xs text-green-700 bg-green-50 border border-green-200 rounded-lg px-3 py-2"
          >
            Downloaded {scriptFilename}. Make it executable once with{' '}
            <code className="font-mono">chmod +x {scriptFilename}</code> or run it with{' '}
            <code className="font-mono">bash {scriptFilename}</code>.
          </p>
        )}

        {errorMessage && (
          <p
            role="alert"
            className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2"
          >
            {errorMessage}
          </p>
        )}
      </section>
    </main>
  );
}
