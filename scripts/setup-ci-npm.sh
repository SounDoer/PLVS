#!/usr/bin/env bash
set -euo pipefail

# Keep shared runner toolchains untouched. GitHub adds this directory for subsequent steps.
manager=$(node -p "require('./package.json').packageManager")
[[ "$manager" =~ ^npm@[0-9]+\.[0-9]+\.[0-9]+$ ]]
prefix=$(node -p "require('node:path').join(process.env.RUNNER_TEMP, 'plvs-npm')")
npm install --prefix "$prefix" --no-save --ignore-scripts --no-audit --no-fund "$manager"
bin=$(node -p "require('node:path').join(process.argv[1], 'node_modules', '.bin')" "$prefix")
echo "$bin" >> "$GITHUB_PATH"
export PATH="$(cd "$bin" && pwd):$PATH"
actual=$(npm --version)
echo "Using npm $actual"
[[ "npm@$actual" == "$manager" ]]
