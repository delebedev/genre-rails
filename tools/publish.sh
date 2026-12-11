#!/bin/sh
# Publish Rails to dlebedev.com/made/rails/.
# Static assets are served at the path they sit at, so the page is copied to
# dist/made/rails/ to match the route. Only what the browser needs goes out.
set -eu
cd "$(dirname "$0")/.."
rm -rf dist
mkdir -p dist/made/rails
cp -R index.html src data dist/made/rails/
wrangler deploy
