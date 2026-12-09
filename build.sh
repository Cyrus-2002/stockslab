#!/bin/sh
set -eu

rm -rf dist
mkdir -p dist
cp server.js package.json run.sh dist/
cp -R src public seed dist/
chmod 755 dist/run.sh
