#!/bin/bash
# Double-click on a Mac. Installs once, then starts the demo and opens it in the browser.
cd "$(dirname "$0")"
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js is not installed. Opening the download page: install the LTS version (22 or newer), then double-click this file again."
  open "https://nodejs.org/en/download"; read -n 1 -s -r -p "Press any key to close"; exit 1
fi
if [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 22 ]; then
  echo "Your Node.js is too old (need 22 or newer). Opening the download page."
  open "https://nodejs.org/en/download"; read -n 1 -s -r -p "Press any key to close"; exit 1
fi
[ -d node_modules ] || npm install || { echo "Install failed. Check your internet and try again."; read -n 1 -s -r -p "Press any key"; exit 1; }
(sleep 12; open "http://localhost:8780") &
echo "Starting the demo. Keep this window open. Close it to stop."
npm run demo
