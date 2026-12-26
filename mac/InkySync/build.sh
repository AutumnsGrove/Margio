#!/usr/bin/env bash
# Build the InkySync menu bar app and its bundled inkagent binary.
#
#   mac/InkySync/build.sh [output.app]
#
# Output defaults to mac/build/InkySync.app (ignored by git).
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../.." && pwd)"
out="${1:-$root/mac/build/InkySync.app}"

rm -rf "$out"
mkdir -p "$out/Contents/MacOS" "$out/Contents/Resources"

cd "$root"
go build -o "$out/Contents/MacOS/inkagent" ./cmd/inkagent

cd "$here"
swiftc -O -framework AppKit -o "$out/Contents/MacOS/InkySync" main.swift
cp Info.plist "$out/Contents/Info.plist"
codesign --force --sign - "$out" >/dev/null 2>&1 || true
echo "built $out"
