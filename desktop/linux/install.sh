#!/bin/bash
# Adds a "Code Reviewer" app launcher with icon, and binds Ctrl+Alt+S to "analyze selection".
# Needs: node 18+, git, and wl-clipboard (Wayland) or xclip/xsel (X11) for reading the selection.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
NODE="$(command -v node)"
APPS="$HOME/.local/share/applications"; mkdir -p "$APPS"
cat > "$APPS/code-reviewer.desktop" <<DESK
[Desktop Entry]
Type=Application
Name=Code Reviewer
Comment=Review changes, logic graph, explain why code exists
Exec=$NODE "$ROOT/bin/code-reviewer.js" serve
Icon=$ROOT/public/icon-512.png
Terminal=false
Categories=Development;
DESK
echo "✓ Launcher: $APPS/code-reviewer.desktop"

CMD="$NODE \"$ROOT/bin/code-reviewer.js\" snip"
if command -v gsettings >/dev/null && gsettings list-schemas | grep -q org.gnome.settings-daemon.plugins.media-keys; then
  KEY=/org/gnome/settings-daemon/plugins/media-keys/custom-keybindings/code-reviewer/
  LIST=$(gsettings get org.gnome.settings-daemon.plugins.media-keys custom-keybindings)
  if [[ "$LIST" != *"$KEY"* ]]; then
    if [[ "$LIST" == "@as []" || "$LIST" == "[]" ]]; then LIST="['$KEY']"; else LIST="${LIST%]*}, '$KEY']"; fi
    gsettings set org.gnome.settings-daemon.plugins.media-keys custom-keybindings "$LIST"
  fi
  S="org.gnome.settings-daemon.plugins.media-keys.custom-keybinding:$KEY"
  gsettings set "$S" name 'Code Reviewer: analyze selection'
  gsettings set "$S" command "$CMD"
  gsettings set "$S" binding '<Control><Alt>s'
  echo "✓ GNOME shortcut Ctrl+Alt+S → analyze selection"
else
  echo "Add a custom keyboard shortcut in your desktop settings:"
  echo "  Keys:    Ctrl+Alt+S"
  echo "  Command: $CMD"
fi
