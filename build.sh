#!/bin/bash

# Build script for translate-area Firefox Add-on
set -e
cd "$(dirname "$0")"

echo "Building Firefox add-on..."

rm -f ../translate-area-firefox.xpi

# Package everything except the build script and docs.
zip -r ../translate-area-firefox.xpi * \
  -x "*.sh" "README.md" "build.sh"

echo "Build complete: ../translate-area-firefox.xpi"
echo "Install: about:debugging -> This Firefox -> Load Temporary Add-on... -> manifest.json"
