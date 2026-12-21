#!/bin/bash
# Builds "Code Reviewer.app" (Dock + menu-bar app with the global ⌃⌘S hotkey).
#   ./desktop/macos/build.sh            → desktop/macos/build/Code Reviewer.app
#   ./desktop/macos/build.sh --install  → also copies it to ~/Applications
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
HOME_DIR="$(cd "$HERE/../.." && pwd)"
BUILD="$HERE/build"
APP="$BUILD/Code Reviewer.app"
mkdir -p "$BUILD"

# Some Command Line Tools releases ship a duplicate Swift module map that breaks every build;
# hide the duplicate through a compiler file overlay instead of touching system files.
FLAGS=()
if [ -f /Library/Developer/CommandLineTools/usr/include/swift/bridging.modulemap ] && [ -f /Library/Developer/CommandLineTools/usr/include/swift/module.modulemap ]; then
  : > "$BUILD/empty.modulemap"
  cat > "$BUILD/overlay.yaml" <<EOF
{ "version": 0, "case-sensitive": "false", "roots": [ { "type": "file", "name": "/Library/Developer/CommandLineTools/usr/include/swift/bridging.modulemap", "external-contents": "$BUILD/empty.modulemap" } ] }
EOF
  FLAGS=(-vfsoverlay "$BUILD/overlay.yaml" -Xcc -ivfsoverlay -Xcc "$BUILD/overlay.yaml")
fi

echo "• Rendering icon"
swiftc "${FLAGS[@]}" -O "$HERE/render-icon.swift" -o "$BUILD/render-icon"
"$BUILD/render-icon" "$HOME_DIR" >/dev/null
iconutil -c icns "$BUILD/AppIcon.iconset" -o "$BUILD/AppIcon.icns"

echo "• Compiling app"
swiftc "${FLAGS[@]}" -O -swift-version 5 -target "$(uname -m)-apple-macos12.0" \
  -framework AppKit -framework Carbon -framework Vision -framework WebKit \
  "$HERE/CodeReviewer.swift" -o "$BUILD/CodeReviewer"

echo "• Assembling bundle"
rm -rf "$APP.tmp"; mkdir -p "$APP.tmp/Contents/MacOS" "$APP.tmp/Contents/Resources"
cp "$BUILD/CodeReviewer" "$APP.tmp/Contents/MacOS/CodeReviewer"
cp "$BUILD/AppIcon.icns" "$APP.tmp/Contents/Resources/AppIcon.icns"
NODE="$(command -v node || true)"
cat > "$APP.tmp/Contents/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleName</key><string>Code Reviewer</string>
  <key>CFBundleDisplayName</key><string>Code Reviewer</string>
  <key>CFBundleIdentifier</key><string>local.code-reviewer.app</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>CFBundleShortVersionString</key><string>0.2.0</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleExecutable</key><string>CodeReviewer</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>LSMinimumSystemVersion</key><string>12.0</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/></dict>
  <key>CRHome</key><string>$HOME_DIR</string>
  <key>CRNode</key><string>$NODE</string>
</dict></plist>
EOF
codesign --force --deep -s - "$APP.tmp" >/dev/null 2>&1 || true
rm -rf "$APP"; mv "$APP.tmp" "$APP"
echo "✓ Built: $APP"

if [ "${1:-}" = "--install" ]; then
  mkdir -p "$HOME/Applications"
  rm -rf "$HOME/Applications/Code Reviewer.app"
  cp -R "$APP" "$HOME/Applications/"
  echo "✓ Installed: ~/Applications/Code Reviewer.app"
fi
