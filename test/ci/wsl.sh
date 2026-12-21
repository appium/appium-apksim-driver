#!/usr/bin/env bash
# Bootstrap the disposable GitHub-hosted WSL distro, then run tests unprivileged.
set -euo pipefail
uname -r | grep -i 'WSL2'
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq curl ca-certificates xz-utils ruby-full build-essential git libdigest-sha-perl \
  ffmpeg libegl1 libegl-mesa0 libgles2 libgl1-mesa-dri libasound2t64 libx11-6 libxext6 libxi6 libxtst6 libxrender1 fontconfig

useradd -m -s /bin/bash tester
mkdir /home/tester/driver
cp -r package*.json tsconfig.json lib scripts test android examples fixtures /home/tester/driver/
chown -R tester:tester /home/tester/driver
workspace=$PWD
cd /home/tester/driver
runuser -u tester -- bash <<'WSL'
set -euo pipefail
export PATH="$HOME/node/bin:/usr/local/bin:/usr/bin:/bin"
node="node-v${WSL_NODE_VERSION}-linux-x64"
url="https://nodejs.org/dist/v$WSL_NODE_VERSION"
curl -fsSL --retry 3 "$url/$node.tar.xz" -o "$node.tar.xz"
curl -fsSL --retry 3 "$url/SHASUMS256.txt" | grep " $node.tar.xz$" | sha256sum -c -
mkdir "$HOME/node"
tar -xf "$node.tar.xz" -C "$HOME/node" --strip-components=1
export GEM_HOME="$HOME/gems"
export PATH="$GEM_HOME/bin:$PATH"
npm install
npm run build
AUTOMATION_NAME=ApkSim PLATFORM=linux_x86_64 bash test/ci/run.sh
WSL
cp compose.xml "$workspace/compose.xml"
