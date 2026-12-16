#!/bin/bash
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
curl -fsSL --retry 3 https://packages.microsoft.com/config/ubuntu/24.04/packages-microsoft-prod.deb -o /tmp/ms.deb
sudo dpkg -i /tmp/ms.deb
sudo apt-get -o Acquire::Retries=3 update -qq
sudo -E apt-get install -y --no-install-recommends git build-essential curl pkg-config libssl-dev libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev libxdo-dev libgtk-3-dev libsqlite3-dev libclang-dev unzip zip jq xz-utils zstd tar cmake powershell binaryen xvfb xauth dbus-x11 webkit2gtk-driver gstreamer1.0-plugins-good gstreamer1.0-libav
curl -fsSL --retry 3 https://awscli.amazonaws.com/awscli-exe-linux-x86_64.zip -o /tmp/aws.zip
unzip -q /tmp/aws.zip -d /tmp
sudo /tmp/aws/install
curl -fsSL --retry 3 https://sh.rustup.rs -o /tmp/rustup.sh
sh /tmp/rustup.sh -y --profile minimal --component rustfmt --target wasm32-unknown-unknown
echo "$HOME/.cargo/bin" >> "$GITHUB_PATH"
