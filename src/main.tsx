/**
 * Copyright (C) 2026 David Ma
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Clockie m1 + Tab Focus Extender — Extension Downloader SPA Entry Point
 *
 * Main project use cases:
 * - Package the Manifest V3 Chrome extension bundle into a versioned `.zip` archive in the browser
 *   for local unpacking and loading via chrome://extensions.
 * - Compute and display the extension's permanent 32-character Chrome Extension ID and OAuth redirect
 *   URI directly from `extension/manifest.json`'s pinned RSA-2048 SPKI DER `"key"`, with one-click copy.
 *
 * Core technologies & official documentation:
 * - React 19 & createRoot: https://react.dev/reference/react-dom/client/createRoot
 * - TypeScript: https://www.typescriptlang.org/docs/
 * - Vite & import.meta.glob: https://vite.dev/guide/features.html#glob-import
 * - Tailwind CSS v4: https://tailwindcss.com/docs
 * - Lucide React Icons: https://lucide.dev/guide/packages/lucide-react
 * - JSZip API: https://stuk.github.io/jszip/documentation/api_jszip.html
 * - Web Crypto SubtleCrypto.digest() (MDN): https://developer.mozilla.org/en-US/docs/Web/API/SubtleCrypto/digest
 * - Clipboard API (MDN): https://developer.mozilla.org/en-US/docs/Web/API/Clipboard/writeText
 * - Chrome Manifest "key" (Permanent ID): https://developer.chrome.com/docs/extensions/reference/manifest/key
 * - Chrome Load Unpacked Extension Guide: https://developer.chrome.com/docs/extensions/get-started/tutorial/hello-world#load-unpacked
 */

import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import './index.css';
import {AppServicesProvider, createAppServices} from './services/appServices.tsx';

const rootContainer = document.getElementById('root');
if (!rootContainer) {
  throw new Error('Root mount element (#root) was not found in index.html.');
}

const appServices = createAppServices();

// Free transient download object URLs on bfcache hide, or fully dispose on true page unload.
window.addEventListener('pagehide', (event) => {
  if (event.persisted) {
    appServices.packager.revokePendingUrls();
    appServices.deployScript.revokePendingUrls();
  } else {
    appServices.dispose();
  }
});

createRoot(rootContainer).render(
  <StrictMode>
    <AppServicesProvider services={appServices}>
      <App />
    </AppServicesProvider>
  </StrictMode>
);
