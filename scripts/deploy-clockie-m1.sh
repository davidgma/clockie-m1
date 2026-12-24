#!/usr/bin/env bash
# Copyright (C) 2026 David Ma
# SPDX-License-Identifier: GPL-3.0-or-later
#
# Purpose: Versioned Bash deployment script for installing Clockie m1 + Tab Focus Extender locally and syncing to pCloud.
# Main use cases:
# - Locate the highest-versioned clockie-m1_v*.zip archive in pCloud downloads (handling Chrome duplicate " (N).zip" suffixes).
# - Verify tools, mount paths, and archive integrity before touching existing extension folders.
# - Extract into a temporary staging folder and sync cleanly to local Chrome setup and pCloud while leaving the source .zip untouched.

# Strict mode:
#   -e: abort on any failing command
#   -u: abort on unset variables
#   -o pipefail: propagate failures through pipelines
set -euo pipefail

# --- Script & extension metadata (validated against extension/shared/version.js) ---
DEPLOY_SCRIPT_VERSION="1.000"
targetDirectory="clockie-m1"
zipBaseName="clockie-m1"

# --- Base directories ---
targetBaseDirectory="$HOME/local/setup/chrome"
sourceDirectory="$HOME/pCloudDrive/2026/downloads"
pcloudBaseDirectory="$HOME/pCloudDrive/2026/subjects/computers/setup/chrome"

# Strip any trailing slashes to keep constructed paths clean.
targetDir="${targetBaseDirectory%/}/${targetDirectory}"
sourceDir="${sourceDirectory%/}"
pcloudDir="${pcloudBaseDirectory%/}/${targetDirectory}"

if [[ -z "$targetDirectory" || -z "$zipBaseName" ]]; then
  echo "Error: targetDirectory and zipBaseName must not be empty." >&2
  exit 1
fi

# Verify required CLI tools before inspecting or changing files.
for requiredTool in unzip mktemp sort; do
  if ! command -v "$requiredTool" >/dev/null 2>&1; then
    echo "Error: Required command '$requiredTool' is not installed or not in PATH." >&2
    exit 1
  fi
done

# Verify the downloads source directory exists and is accessible (e.g., pCloudDrive mounted).
if [[ ! -d "$sourceDir" ]]; then
  echo "Error: Source downloads directory '$sourceDir' does not exist (is pCloudDrive mounted?)." >&2
  exit 1
fi

# Portable helper returning a file's modification time as Unix epoch seconds (GNU Linux or BSD macOS).
get_mtime_epoch() {
  local filePath="$1"
  if stat -c '%Y' "$filePath" >/dev/null 2>&1; then
    stat -c '%Y' "$filePath"
  elif stat -f '%m' "$filePath" >/dev/null 2>&1; then
    stat -f '%m' "$filePath"
  else
    echo "0"
  fi
}

# Sync a staged directory cleanly into a destination directory without leaving stale files or dotfiles behind.
sync_directory() {
  local stagingSrc="$1"
  local destination="$2"

  if [[ -z "$destination" || "$destination" == "/" ]]; then
    echo "Error: Refusing to sync into unsafe destination '$destination'." >&2
    exit 1
  fi

  mkdir -p "$destination"

  if command -v rsync >/dev/null 2>&1; then
    rsync -a --delete "${stagingSrc%/}/" "${destination%/}/"
  else
    # Safe fallback when rsync is unavailable: remove all children (including dotfiles), then copy preserved attributes.
    find "$destination" -mindepth 1 -maxdepth 1 -exec rm -rf -- {} +
    cp -a "${stagingSrc%/}/." "${destination%/}/"
  fi
}

# Collect candidate archives matching <zipBaseName>_v*.zip without failing on empty globs.
shopt -s nullglob
rawCandidates=("$sourceDir/${zipBaseName}_v"*.zip)
shopt -u nullglob

if (( ${#rawCandidates[@]} == 0 )); then
  echo "Error: No matching '${zipBaseName}_v*.zip' archive found in '$sourceDir'." >&2
  exit 1
fi

# Parse each archive filename, extracting semantic version while allowing Chrome duplicate suffixes like " (1).zip".
# Format each record as: <version>\t<mtime_epoch>\t<full_path>
candidateRegex="^${zipBaseName}_v([0-9]+(\.[0-9]+)*)( \([0-9]+\))?\.zip$"
candidateRecords=()

for candidatePath in "${rawCandidates[@]}"; do
  candidateName="$(basename -- "$candidatePath")"
  if [[ "$candidateName" =~ $candidateRegex ]]; then
    parsedVersion="${BASH_REMATCH[1]}"
    mtimeEpoch="$(get_mtime_epoch "$candidatePath")"
    candidateRecords+=("${parsedVersion}"$'\t'"${mtimeEpoch}"$'\t'"${candidatePath}")
  fi
done

if (( ${#candidateRecords[@]} == 0 )); then
  echo "Error: Found '${zipBaseName}_v*.zip' files in '$sourceDir', but none had a valid version format." >&2
  exit 1
fi

# Sort primarily by version number (sort -V), breaking ties by newest modification time (numeric ascending -> last wins).
selectedRecord="$(
  printf '%s\n' "${candidateRecords[@]}" \
    | LC_ALL=C sort -t $'\t' -k1,1V -k2,2n \
    | tail -n 1
)"

IFS=$'\t' read -r selectedVersion selectedMtime selectedZip <<< "$selectedRecord"
selectedZipName="$(basename -- "$selectedZip")"

echo "Deploy script version: $DEPLOY_SCRIPT_VERSION"
echo "Selected archive:      $selectedZipName (version $selectedVersion)"
echo "Source archive kept:   $selectedZip"
echo "Local destination:     $targetDir"
echo "pCloud destination:    $pcloudDir"

# Verify archive integrity before modifying any existing installation files.
unzip -tq "$selectedZip"

# Extract into an isolated temporary staging folder and guarantee cleanup on exit or error.
stagingDir="$(mktemp -d)"
cleanup() {
  if [[ -n "${stagingDir:-}" && -d "$stagingDir" ]]; then
    rm -rf -- "$stagingDir"
  fi
}
trap cleanup EXIT

unzip -q -o "$selectedZip" -d "$stagingDir"

# Sync unpacked files into the local Chrome extension directory (original .zip stays untouched in $sourceDir).
sync_directory "$stagingDir" "$targetDir"

# Sync unpacked files into pCloud if pCloudDrive is mounted.
if [[ -d "$pcloudBaseDirectory" || -d "$HOME/pCloudDrive" ]]; then
  sync_directory "$stagingDir" "$pcloudDir"
  echo "Synced unpacked extension to pCloud: $pcloudDir"
else
  echo "Warning: '$HOME/pCloudDrive' does not appear to be mounted; skipped pCloud sync." >&2
fi

echo ""
echo "Unpacked extension contents ($targetDir):"
ls -la "$targetDir"
