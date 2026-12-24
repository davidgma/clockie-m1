/**
 * Copyright (C) 2026 David Ma
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Purpose: Composition root factory and React Context provider wiring all downloader SPA services.
 * Main use cases:
 * - Discover extension files, the root GPLv3 LICENSE, and the repo-managed Bash deploy script once.
 * - Provide swappable AppServices instances to React hooks via Context and clean up transient URLs safely.
 */

import {createContext, useContext, useEffect, useMemo, type ReactNode} from 'react';
import licenseRaw from '../../LICENSE?raw';
import deployScriptRaw from '../../scripts/deploy-clockie-m1.sh?raw';
import {buildExtensionFileMap, type AppServices} from '../shared/extensionDomain';
import {ClipboardService} from './ClipboardService';
import {DeployScriptService} from './DeployScriptService';
import {ExtensionPackagerService} from './ExtensionPackagerService';

// Build-time discovery of all text/SVG files and binary PNG icons under /extension/**.
const rawExtensionModules = import.meta.glob<string>(
  '../../extension/**/*.{json,js,html,css,svg}',
  {query: '?raw', import: 'default', eager: true}
);

const binaryExtensionModules = import.meta.glob<string>('../../extension/**/*.png', {
  query: '?url',
  import: 'default',
  eager: true,
});

/**
 * Instantiates and wires concrete SPA infrastructure services once at the composition root.
 */
export function createAppServices(): AppServices {
  const packager = new ExtensionPackagerService({
    textFiles: {
      ...buildExtensionFileMap(rawExtensionModules),
      // Include the single-source root GPLv3 LICENSE inside every distributed extension ZIP.
      LICENSE: licenseRaw,
    },
    binaryFiles: buildExtensionFileMap(binaryExtensionModules),
  });
  const deployScript = new DeployScriptService({
    scriptContent: deployScriptRaw,
  });
  const clipboard = new ClipboardService();

  return {
    packager,
    deployScript,
    clipboard,
    dispose() {
      packager.dispose();
      deployScript.dispose();
      clipboard.dispose();
    },
  };
}

const AppServicesContext = createContext<AppServices | null>(null);

interface AppServicesProviderProps {
  services?: AppServices;
  children: ReactNode;
}

/**
 * Injects AppServices into the React component tree and cleans up transient download URLs on unmount.
 * Note: Uses non-destructive revokePendingUrls() in effect cleanup so React StrictMode's simulated
 * mount -> unmount -> remount cycle never permanently disposes a memoized service instance.
 */
export function AppServicesProvider({services, children}: AppServicesProviderProps) {
  const resolvedServices = useMemo(() => services ?? createAppServices(), [services]);
  const ownsServices = services === undefined;

  useEffect(() => {
    return () => {
      if (ownsServices) {
        resolvedServices.packager.revokePendingUrls();
        resolvedServices.deployScript.revokePendingUrls();
      }
    };
  }, [ownsServices, resolvedServices]);

  return (
    <AppServicesContext.Provider value={resolvedServices}>
      {children}
    </AppServicesContext.Provider>
  );
}

/**
 * Reads injected AppServices inside custom hooks, failing loudly if used outside AppServicesProvider.
 */
export function useAppServices(): AppServices {
  const services = useContext(AppServicesContext);
  if (!services) {
    throw new Error('useAppServices() must be called inside <AppServicesProvider>.');
  }
  return services;
}
