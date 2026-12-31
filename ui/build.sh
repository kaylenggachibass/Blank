#!/bin/sh
cd "$(dirname "$0")" && node emoji.mjs &&
for entry in main:app quick:quick; do
  npx esbuild "src/${entry%:*}.js" --bundle --minify --format=iife --target=chrome110 --legal-comments=eof --charset=utf8 --outfile="dist/${entry#*:}.js" --metafile="dist/${entry#*:}.meta.json" || exit 1
done &&
node licenses.mjs
