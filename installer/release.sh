#!/bin/sh
# Полная сборка: интерфейс, exe, установщик, portable-архив.
set -e
cd "$(dirname "$0")/.."
# Номер версии задан в Cargo.toml (и в assets/app.rc для свойств exe).
V=$(sed -n 's/^version = "\(.*\)"/\1/p' Cargo.toml)
grep -q "version: '$V'" ui/src/whatsnew.js || { echo "Нет записи о версии $V в ui/src/whatsnew.js (окно «Что нового»)"; exit 1; }
./ui/build.sh
. ./env.sh
cargo build --release --target x86_64-pc-windows-gnu -Z build-std=std,panic_abort
mkdir -p dist
cp "$(ls -t target/x86_64-pc-windows-gnu/release/build/webview2-com-sys-*/out/x64/WebView2Loader.dll | head -1)" dist/
cp dist/WebView2Loader.dll installer/loader.bin
rm -f dist/Blank-Setup-*.exe
(cd installer && makensis -V2 -INPUTCHARSET UTF8 -DVERSION="$V" blank.nsi)
rm installer/loader.bin
rm -rf dist/portable dist/Blank-portable-*.zip
mkdir -p dist/portable/Blank
cp target/x86_64-pc-windows-gnu/release/blank.exe dist/portable/Blank/Blank.exe
cp dist/WebView2Loader.dll dist/portable/Blank/
(cd dist/portable && zip -qr "../Blank-portable-$V.zip" Blank)
rm -rf dist/portable
