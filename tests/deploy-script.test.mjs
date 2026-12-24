/**
 * Purpose: Automated end-to-end sandbox tests for scripts/deploy-clockie-m1.sh.
 * Main use cases:
 * - Verify version-first sorting (sort -V) with mtime tie-breaking on Chrome duplicate " (1).zip" files.
 * - Verify source .zip files stay untouched in downloads/ and are never copied into target or pCloud folders.
 * - Verify staging extraction + clean deletion of stale files (including dotfiles) in both rsync and find+cp fallback modes.
 * - Verify integrity failure (corrupted ZIP) aborts before modifying existing installed files.
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import JSZip from "jszip";

import { DEPLOY_SCRIPT_VERSION, DEPLOY_TARGET_DIRECTORY, ZIP_BASE_NAME } from "../extension/shared/version.js";

const SCRIPT_PATH = path.resolve("scripts/deploy-clockie-m1.sh");

/**
 * Writes a real ZIP file with the specified entries and modification time (epoch seconds).
 */
async function writeZipArchive(filePath, entries, mtimeEpochSec) {
  const zip = new JSZip();
  for (const [entryPath, content] of Object.entries(entries)) {
    zip.file(entryPath, content);
  }
  const buffer = await zip.generateAsync({ type: "nodebuffer" });
  fs.writeFileSync(filePath, buffer);
  const mtimeDate = new Date(mtimeEpochSec * 1000);
  fs.utimesSync(filePath, mtimeDate, mtimeDate);
}

/**
 * Sets up a disposable HOME directory mirroring the script's expected local + pCloud paths.
 */
function createSandbox() {
  const sandboxHome = fs.mkdtempSync(path.join(os.tmpdir(), "clockie-deploy-test-"));
  const downloadsDir = path.join(sandboxHome, "pCloudDrive/2026/downloads");
  const localTargetDir = path.join(sandboxHome, "local/setup/chrome", DEPLOY_TARGET_DIRECTORY);
  const pcloudTargetDir = path.join(
    sandboxHome,
    "pCloudDrive/2026/subjects/computers/setup/chrome",
    DEPLOY_TARGET_DIRECTORY
  );

  fs.mkdirSync(downloadsDir, { recursive: true });
  fs.mkdirSync(localTargetDir, { recursive: true });
  fs.mkdirSync(pcloudTargetDir, { recursive: true });

  return {
    sandboxHome,
    downloadsDir,
    localTargetDir,
    pcloudTargetDir,
    cleanup: () => fs.rmSync(sandboxHome, { recursive: true, force: true }),
  };
}

test("deploy-clockie-m1.sh selects highest version + newest duplicate, keeps source zip, and syncs cleanly", async () => {
  const sandbox = createSandbox();
  try {
    // Seed stale files (including a hidden dotfile) to verify clean replacement.
    fs.writeFileSync(path.join(sandbox.localTargetDir, "stale-old-file.txt"), "stale");
    fs.writeFileSync(path.join(sandbox.localTargetDir, ".stale-hidden"), "stale");
    fs.writeFileSync(path.join(sandbox.pcloudTargetDir, "stale-pcloud.txt"), "stale");

    // Lower version with a NEWER timestamp must lose to higher version (sort -V first).
    const olderVersionNewerTime = path.join(sandbox.downloadsDir, `${ZIP_BASE_NAME}_v3.055.zip`);
    const targetVersionFirst = path.join(sandbox.downloadsDir, `${ZIP_BASE_NAME}_v3.056.zip`);
    const targetVersionDuplicate = path.join(
      sandbox.downloadsDir,
      `${ZIP_BASE_NAME}_v3.056 (1).zip`
    );

    await writeZipArchive(
      olderVersionNewerTime,
      { "manifest.json": '{"version_name":"3.055"}', "marker.txt": "from-3.055" },
      1_700_009_999
    );
    await writeZipArchive(
      targetVersionFirst,
      { "manifest.json": '{"version_name":"3.056"}', "marker.txt": "from-3.056-first" },
      1_700_000_100
    );
    await writeZipArchive(
      targetVersionDuplicate,
      {
        "manifest.json": '{"version_name":"3.056"}',
        "marker.txt": "from-3.056-duplicate",
        "assets/N3-16.png": "png-bytes",
      },
      1_700_000_200
    );

    const output = execFileSync("bash", [SCRIPT_PATH], {
      env: { ...process.env, HOME: sandbox.sandboxHome },
      encoding: "utf8",
    });

    // Output prints script version, winning archive, and both destination paths.
    assert.match(output, new RegExp(`Deploy script version:\\s+${DEPLOY_SCRIPT_VERSION}`));
    assert.match(output, /clockie-m1_v3\.056 \(1\)\.zip/);
    assert.ok(output.includes(sandbox.localTargetDir));
    assert.ok(output.includes(sandbox.pcloudTargetDir));

    // Original source .zip files remain completely untouched in downloads/.
    assert.ok(fs.existsSync(olderVersionNewerTime));
    assert.ok(fs.existsSync(targetVersionFirst));
    assert.ok(fs.existsSync(targetVersionDuplicate));

    // Both local and pCloud targets contain the winning archive's unpacked files, no stale files, and no .zip files.
    for (const destDir of [sandbox.localTargetDir, sandbox.pcloudTargetDir]) {
      assert.equal(
        fs.readFileSync(path.join(destDir, "marker.txt"), "utf8"),
        "from-3.056-duplicate"
      );
      assert.ok(fs.existsSync(path.join(destDir, "assets/N3-16.png")));
      assert.equal(fs.existsSync(path.join(destDir, "stale-old-file.txt")), false);
      assert.equal(fs.existsSync(path.join(destDir, ".stale-hidden")), false);
      assert.equal(fs.existsSync(path.join(destDir, "stale-pcloud.txt")), false);

      const entries = fs.readdirSync(destDir);
      assert.equal(
        entries.some((name) => name.endsWith(".zip")),
        false,
        `No .zip archive should be copied into ${destDir}`
      );
    }
  } finally {
    sandbox.cleanup();
  }
});

test("deploy-clockie-m1.sh works identically with the find + cp fallback when rsync is absent", async () => {
  const sandbox = createSandbox();
  const fakeBinDir = fs.mkdtempSync(path.join(os.tmpdir(), "clockie-no-rsync-bin-"));
  try {
    // Symlink all required core utilities EXCEPT rsync into an isolated PATH.
    for (const cmd of ["bash", "unzip", "mktemp", "sort", "tail", "basename", "stat", "mkdir", "find", "rm", "cp", "ls"]) {
      const resolved = execFileSync("which", [cmd], { encoding: "utf8" }).trim();
      fs.symlinkSync(resolved, path.join(fakeBinDir, cmd));
    }

    fs.writeFileSync(path.join(sandbox.localTargetDir, ".stale-dotfile"), "old");
    const archivePath = path.join(sandbox.downloadsDir, `${ZIP_BASE_NAME}_v3.056.zip`);
    await writeZipArchive(
      archivePath,
      { "manifest.json": '{"version_name":"3.056"}', "fallback.txt": "ok" },
      1_700_000_500
    );

    execFileSync("bash", [SCRIPT_PATH], {
      env: { HOME: sandbox.sandboxHome, PATH: fakeBinDir },
      encoding: "utf8",
    });

    assert.equal(fs.readFileSync(path.join(sandbox.localTargetDir, "fallback.txt"), "utf8"), "ok");
    assert.equal(fs.existsSync(path.join(sandbox.localTargetDir, ".stale-dotfile")), false);
    assert.equal(fs.readFileSync(path.join(sandbox.pcloudTargetDir, "fallback.txt"), "utf8"), "ok");
    assert.ok(fs.existsSync(archivePath));
  } finally {
    sandbox.cleanup();
    fs.rmSync(fakeBinDir, { recursive: true, force: true });
  }
});

test("deploy-clockie-m1.sh aborts before modifying existing files if the selected archive is corrupt", () => {
  const sandbox = createSandbox();
  try {
    const existingMarker = path.join(sandbox.localTargetDir, "keep-me.txt");
    fs.writeFileSync(existingMarker, "intact");

    const corruptZip = path.join(sandbox.downloadsDir, `${ZIP_BASE_NAME}_v3.999.zip`);
    fs.writeFileSync(corruptZip, "not-a-valid-zip-file");

    assert.throws(() => {
      execFileSync("bash", [SCRIPT_PATH], {
        env: { ...process.env, HOME: sandbox.sandboxHome },
        stdio: "pipe",
      });
    });

    // Existing installation must remain untouched after failed unzip -tq check.
    assert.equal(fs.readFileSync(existingMarker, "utf8"), "intact");
  } finally {
    sandbox.cleanup();
  }
});
