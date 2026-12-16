#!/bin/bash
set -euo pipefail
# The managed Run Command supplies protected named parameters in the environment.
: "$jit" "$download" "$digest"
install -d -o omniadmin -g omniadmin /opt/runner
curl -fsSL --retry 3 "$download" -o /tmp/runner.tar.gz
echo "$digest  /tmp/runner.tar.gz" | sha256sum -c -
sudo -u omniadmin tar -xzf /tmp/runner.tar.gz -C /opt/runner
echo TOOLS_B64 | base64 -d >/opt/runner/tools.sh
install -m 0600 -o omniadmin -g omniadmin /dev/null /opt/runner/.jit
printf '%s' "$jit" > /opt/runner/.jit
unset jit
systemd-run --unit=omni-runner --uid=omniadmin --setenv=HOME=/home/omniadmin --working-directory=/opt/runner \
  /bin/bash -ec 'config=$(cat .jit); rm .jit; exec ./run.sh --jitconfig "$config"'
