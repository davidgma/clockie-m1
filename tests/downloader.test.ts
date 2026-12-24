/**
 * Purpose: Automated unit tests for the SPA pure domain layer and OOP infrastructure services.
 * Main use cases:
 * - Verify manifest parsing, underscore _v ZIP filename derivation, glob path normalization, and SHA-256 ID mapping.
 * - Verify deploy script metadata parsing, Unix-LF validation, and DeployScriptService lifecycle/disposal.
 * - Verify ClipboardService validation/error wrapping and ExtensionPackagerService identity, ZIP packaging, and dispose().
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import JSZip from 'jszip';

import {APP_VERSION} from '../extension/shared/version.js';
import {ClipboardService} from '../src/services/ClipboardService.ts';
import {DeployScriptService} from '../src/services/DeployScriptService.ts';
import {ExtensionPackagerService} from '../src/services/ExtensionPackagerService.ts';
import {
  buildDeployScriptFilename,
  buildExtensionFileMap,
  buildExtensionZipFilename,
  ClipboardError,
  decodeBase64ToBytes,
  DEPLOY_SCRIPT_VERSION,
  DEPLOY_TARGET_DIRECTORY,
  DeployScriptError,
  deriveExtensionIdFromSha256,
  DownloaderError,
  IdentityError,
  PackagingError,
  parseDeployScriptMetadata,
  parseExtensionManifest,
  resolveExtensionVersion,
  validateDeployScript,
  ZIP_BASE_NAME,
} from '../src/shared/extensionDomain.ts';

const EXPECTED_EXTENSION_ID = 'kkmoamhhecacclkpfeflfmegoklfcchf';

test('buildExtensionFileMap preserves relative subfolders from Vite glob paths', () => {
  const mapped = buildExtensionFileMap({
    '../../extension/manifest.json': '{}',
    '../../extension/assets/N3-16.png': '/assets/N3-16.png',
    '../../extension/infrastructure/MessageBus.js': 'export class MessageBus {}',
  });

  assert.deepEqual(mapped, {
    'manifest.json': '{}',
    'assets/N3-16.png': '/assets/N3-16.png',
    'infrastructure/MessageBus.js': 'export class MessageBus {}',
  });
});

test('parseExtensionManifest validates required fields and builds underscore _v ZIP filenames', () => {
  const manifest = parseExtensionManifest(
    JSON.stringify({version: '3.0.5.6', version_name: '3.056', key: 'AAAA'})
  );
  assert.equal(resolveExtensionVersion(manifest), '3.056');
  assert.equal(buildExtensionZipFilename('3.056'), `${ZIP_BASE_NAME}_v3.056.zip`);
  assert.equal(buildExtensionZipFilename('3.056'), 'clockie-m1_v3.056.zip');
  assert.equal(
    buildDeployScriptFilename(),
    `deploy-${DEPLOY_TARGET_DIRECTORY}_v${DEPLOY_SCRIPT_VERSION}.sh`
  );

  assert.throws(() => parseExtensionManifest(undefined), PackagingError);
  assert.throws(() => parseExtensionManifest('{not-json'), PackagingError);
  assert.throws(() => parseExtensionManifest(JSON.stringify({key: 'AAAA'})), PackagingError);
  assert.throws(() => parseExtensionManifest(JSON.stringify({version: '3.0.5.6'})), IdentityError);
});

test('deriveExtensionIdFromSha256 and decodeBase64ToBytes validate boundaries and typed errors', () => {
  const zeroDigest = new Uint8Array(32);
  const derived = deriveExtensionIdFromSha256(zeroDigest);
  assert.equal(derived.extensionId, 'a'.repeat(32));
  assert.equal(derived.oauthRedirectUri, `https://${'a'.repeat(32)}.chromiumapp.org/`);

  assert.throws(() => deriveExtensionIdFromSha256(new Uint8Array(4)), IdentityError);
  assert.throws(() => decodeBase64ToBytes(''), IdentityError);

  const err = new PackagingError('zip failed', {cause: new Error('disk')});
  assert.ok(err instanceof DownloaderError);
  assert.equal(err.name, 'PackagingError');
});

test('validateDeployScript and DeployScriptService validate scripts/deploy-clockie-m1.sh and lifecycle', async () => {
  const rawScript = fs.readFileSync('scripts/deploy-clockie-m1.sh', 'utf8');
  const metadata = parseDeployScriptMetadata(rawScript);

  assert.deepEqual(metadata, {
    scriptVersion: DEPLOY_SCRIPT_VERSION,
    targetDirectory: DEPLOY_TARGET_DIRECTORY,
    zipBaseName: ZIP_BASE_NAME,
  });

  // Reject CRLF line endings or mismatched metadata.
  assert.throws(() => validateDeployScript(rawScript.replace(/\n/g, '\r\n')), DeployScriptError);
  assert.throws(
    () =>
      validateDeployScript(
        rawScript.replace(`DEPLOY_SCRIPT_VERSION="${DEPLOY_SCRIPT_VERSION}"`, 'DEPLOY_SCRIPT_VERSION="9.999"')
      ),
    DeployScriptError
  );
  assert.throws(
    () =>
      validateDeployScript(
        rawScript.replace(`zipBaseName="${ZIP_BASE_NAME}"`, 'zipBaseName="wrong-name"')
      ),
    DeployScriptError
  );

  const service = new DeployScriptService({scriptContent: rawScript});
  assert.equal(service.scriptFilename, `deploy-clockie-m1_v${DEPLOY_SCRIPT_VERSION}.sh`);

  const blob = service.buildScriptBlob();
  const blobText = await blob.text();
  assert.equal(blobText, rawScript);
  assert.equal(blobText.includes('\r'), false);

  // Non-destructive cleanup keeps the service usable across React StrictMode remounts.
  service.revokePendingUrls();
  assert.ok(service.buildScriptBlob().size > 0);

  // Permanent disposal blocks subsequent script packaging.
  service.dispose();
  assert.throws(() => service.buildScriptBlob(), DeployScriptError);
});

test('ClipboardService validates input and wraps blocked clipboard writes in ClipboardError', async () => {
  const written: string[] = [];
  const working = new ClipboardService({
    writeText: async (text) => {
      written.push(text);
    },
  });

  await working.copyText(EXPECTED_EXTENSION_ID);
  assert.deepEqual(written, [EXPECTED_EXTENSION_ID]);
  await assert.rejects(() => working.copyText(''), ClipboardError);
  working.dispose();

  const blocked = new ClipboardService({
    writeText: async () => {
      throw new Error('NotAllowedError');
    },
  });
  await assert.rejects(() => blocked.copyText('abc'), ClipboardError);
  blocked.dispose();
});

test('ExtensionPackagerService computes the pinned Extension ID and builds a valid ZIP Blob', async () => {
  const manifestText = fs.readFileSync('extension/manifest.json', 'utf8');
  const fakePngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

  const packager = new ExtensionPackagerService({
    textFiles: {
      'manifest.json': manifestText,
      'shared/version.js': 'export const APP_VERSION = "3.056";',
    },
    binaryFiles: {
      'assets/N3-16.png': 'https://local.test/assets/N3-16.png',
    },
    fetchFn: (async () => ({
      ok: true,
      status: 200,
      arrayBuffer: async () => fakePngBytes.buffer,
    })) as unknown as typeof fetch,
  });

  assert.equal(packager.zipFilename, `${ZIP_BASE_NAME}_v${APP_VERSION}.zip`);

  const identity = await packager.computeIdentity();
  assert.equal(identity.extensionId, EXPECTED_EXTENSION_ID);
  assert.equal(identity.oauthRedirectUri, `https://${EXPECTED_EXTENSION_ID}.chromiumapp.org/`);

  const zipBlob = await packager.buildZipBlob();
  const archive = await JSZip.loadAsync(await zipBlob.arrayBuffer());
  assert.ok(archive.file('manifest.json'));
  assert.ok(archive.file('shared/version.js'));
  assert.ok(archive.file('assets/N3-16.png'));

  // Non-destructive cleanup (used on React StrictMode effect remounts and bfcache pagehide)
  // must leave the packager usable for subsequent downloads.
  packager.revokePendingUrls();
  const secondBlob = await packager.buildZipBlob();
  assert.ok(secondBlob.size > 0);

  packager.dispose();
  await assert.rejects(() => packager.buildZipBlob(), PackagingError);
});
