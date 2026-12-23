#!/bin/sh
# Installs Chromium and the system packages it needs, then runs the given command.
# Downloads are kept in `.ci-browser`, which is the cached output of the `ci:browser` task.
set -eu

dir="$PWD/.ci-browser"
mkdir -p "$dir/apt/archives/partial" "$dir/apt/lists/partial"

cat > "$dir/apt.conf" <<EOF
Dir::Cache::archives "$dir/apt/archives";
Dir::State::lists "$dir/apt/lists";
APT::Sandbox::User "root";
EOF

export PLAYWRIGHT_BROWSERS_PATH="$dir/browsers"
APT_CONFIG="$dir/apt.conf" playwright-core install --with-deps --only-shell chromium

if [ "$#" -gt 0 ]; then
  exec "$@"
fi
