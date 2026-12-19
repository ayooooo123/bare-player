#!/usr/bin/env bash
# Builds size-optimized native N-API prebuilds (Bare + BareKit + Node.js)
# into npm/<platform>-<arch>/prebuilds/<platform>-<arch>/bare-player.bare.
#
# Usage:
#   ./native/build.sh darwin-arm64
#   ./native/build.sh ios-arm64
#   ./native/build.sh linux-x64
#   FFMPEG_DIR=/path/to/prefix ./native/build.sh linux-x64 ffmpeg
#   ./native/build.sh android-arm64
#   ./native/build.sh win32-x64
set -euo pipefail

ROOT="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"
NATIVE="$ROOT/native"
TARGET_KEY="${1:-}"
TIER="${2:-lite}"

if [ -z "$TARGET_KEY" ]; then
  echo "Usage: $0 <darwin-arm64|ios-arm64|linux-x64|android-arm64|win32-x64> [lite|full|ffmpeg]" >&2
  exit 1
fi

PROFILE="release-lite"
FEATURES_ARGS="--no-default-features --features lite"
OUT_NAME="bare-player.bare"
case "$TIER" in
  lite) ;;
  full)
    PROFILE="release"
    FEATURES_ARGS="--no-default-features --features full"
    OUT_NAME="bare-player-full.bare"
    ;;
  ffmpeg)
    if [ "$TARGET_KEY" != linux-x64 ]; then
      echo "The custom ffmpeg build requires linux-x64" >&2
      exit 1
    fi
    PROFILE="release"
    FEATURES_ARGS="--locked --no-default-features --features ffmpeg"
    OUT_NAME="bare-player-ffmpeg.bare"
    ;;
  *) echo "Unsupported tier: $TIER" >&2; exit 1 ;;
esac

if [ "$TIER" != ffmpeg ] && [ -z "${RUSTUP_TOOLCHAIN:-}" ]; then
  SYSROOT="$(rustc --print sysroot 2>/dev/null || true)"
  if [ ! -f "$SYSROOT/lib/rustlib/src/rust/library/Cargo.lock" ] && rustup toolchain list 2>/dev/null | grep -q '^nightly'; then
    export RUSTUP_TOOLCHAIN=nightly
  fi
fi

REMAP_CARGO="${CARGO_HOME:-$HOME/.cargo}"
REMAP_NATIVE="$NATIVE"
if command -v cygpath >/dev/null 2>&1; then
  REMAP_CARGO="$(cygpath -w "$REMAP_CARGO")"
  REMAP_NATIVE="$(cygpath -w "$REMAP_NATIVE")"
fi
REMAP_FLAGS="--remap-path-prefix=$REMAP_CARGO=/cargo --remap-path-prefix=$REMAP_NATIVE=/src"
COMMON_FLAGS="-Z unstable-options -C panic=immediate-abort -C force-unwind-tables=no -Z location-detail=none -Z fmt-debug=none $REMAP_FLAGS"
BUILD_STD_ARGS="-Z build-std=std,panic_abort -Z build-std-features=optimize_for_size"

cd "$NATIVE"
if [ "$TIER" = ffmpeg ]; then
  # The host provides shared libraries. Do not rebuild std or replace a prebuild.
  COMMON_FLAGS="$REMAP_FLAGS --remap-path-prefix=$(rustc --print sysroot)=/rust"
  # Optimize the native conversion loop for speed. Dependency overrides stay in force.
  export CARGO_PROFILE_RELEASE_OPT_LEVEL=3
  BUILD_STD_ARGS=""
else
  export RUSTC_BOOTSTRAP=1
fi

case "$TARGET_KEY" in
  darwin-arm64)
    TRIPLE="aarch64-apple-darwin"
    ARTIFACT="target/$TRIPLE/$PROFILE/libbare_player_native.dylib"
    export RUSTFLAGS="$COMMON_FLAGS -C link-arg=-undefined -C link-arg=dynamic_lookup -C link-arg=-Wl,-install_name,@rpath/$OUT_NAME -C link-arg=-Wl,-exported_symbols_list,$NATIVE/exports.darwin -C link-arg=-Wl,-dead_strip"
    cargo build --profile "$PROFILE" --target "$TRIPLE" $FEATURES_ARGS $BUILD_STD_ARGS
    OUT_DIR="$ROOT/npm/darwin-arm64/prebuilds/darwin-arm64"
    mkdir -p "$OUT_DIR"
    cp "$ARTIFACT" "$OUT_DIR/$OUT_NAME"
    strip -x "$OUT_DIR/$OUT_NAME"
    install_name_tool -id "@rpath/$OUT_NAME" "$OUT_DIR/$OUT_NAME"
    codesign --force --sign - "$OUT_DIR/$OUT_NAME" >/dev/null 2>&1 || true
    ;;
  ios-arm64)
    TRIPLE="aarch64-apple-ios"
    export IPHONEOS_DEPLOYMENT_TARGET="${IPHONEOS_DEPLOYMENT_TARGET:-15.0}"
    ARTIFACT="target/$TRIPLE/$PROFILE/libbare_player_native.dylib"
    export RUSTFLAGS="$COMMON_FLAGS -C link-arg=-undefined -C link-arg=dynamic_lookup -C link-arg=-Wl,-install_name,@rpath/$OUT_NAME -C link-arg=-Wl,-exported_symbols_list,$NATIVE/exports.darwin -C link-arg=-Wl,-dead_strip"
    cargo build --profile "$PROFILE" --target "$TRIPLE" $FEATURES_ARGS $BUILD_STD_ARGS
    OUT_DIR="$ROOT/npm/ios-arm64/prebuilds/ios-arm64"
    mkdir -p "$OUT_DIR"
    cp "$ARTIFACT" "$OUT_DIR/$OUT_NAME"
    strip -x "$OUT_DIR/$OUT_NAME"
    install_name_tool -id "@rpath/$OUT_NAME" "$OUT_DIR/$OUT_NAME"
    codesign --force --sign - "$OUT_DIR/$OUT_NAME" >/dev/null 2>&1 || true
    ;;
  linux-x64)
    TRIPLE="x86_64-unknown-linux-gnu"
    ARTIFACT="${CARGO_TARGET_DIR:-target}/$TRIPLE/$PROFILE/libbare_player_native.so"
    export RUSTFLAGS="$COMMON_FLAGS -C link-arg=-Wl,--gc-sections -C link-arg=-Wl,--version-script=$NATIVE/exports.map -C link-arg=-Wl,--allow-shlib-undefined"
    cargo build --profile "$PROFILE" --target "$TRIPLE" $FEATURES_ARGS $BUILD_STD_ARGS
    OUT_DIR="$ROOT/npm/linux-x64/prebuilds/linux-x64"
    if [ "$TIER" = ffmpeg ]; then OUT_DIR="$(dirname "$ARTIFACT")"; fi
    mkdir -p "$OUT_DIR"
    cp "$ARTIFACT" "$OUT_DIR/$OUT_NAME"
    strip --strip-all "$OUT_DIR/$OUT_NAME"
    ;;
  android-arm64)
    TRIPLE="aarch64-linux-android"
    NDK_ROOT="${ANDROID_NDK_HOME:-}"
    if [ -z "$NDK_ROOT" ]; then
      for cand in "$HOME/Android/Sdk/ndk/27.1.12297006" "$HOME/Android/Sdk/ndk/29.0.14206865" "$HOME/Library/Android/sdk/ndk/27.1.12297006" "$HOME/Library/Android/sdk/ndk/29.0.14206865"; do
        if [ -d "$cand" ]; then
          NDK_ROOT="$cand"
          break
        fi
      done
    fi
    if [ -z "$NDK_ROOT" ]; then
      echo "ERROR: ANDROID_NDK_HOME not found" >&2
      exit 1
    fi
    HOST_TAG="linux-x86_64"
    [ "$(uname -s)" = "Darwin" ] && HOST_TAG="darwin-x86_64"
    NDK_BIN="$NDK_ROOT/toolchains/llvm/prebuilt/$HOST_TAG/bin"
    export CARGO_TARGET_AARCH64_LINUX_ANDROID_LINKER="$NDK_BIN/aarch64-linux-android24-clang"
    export CC_aarch64_linux_android="$NDK_BIN/aarch64-linux-android24-clang"
    export AR_aarch64_linux_android="$NDK_BIN/llvm-ar"
    ARTIFACT="target/$TRIPLE/$PROFILE/libbare_player_native.so"
    export RUSTFLAGS="$COMMON_FLAGS -C link-arg=-Wl,--gc-sections -C link-arg=-Wl,--icf=all -C link-arg=-Wl,--pack-dyn-relocs=android -C link-arg=-Wl,-z,max-page-size=16384 -C link-arg=-Wl,--version-script=$NATIVE/exports.map -C link-arg=-Wl,--allow-shlib-undefined"
    cargo build --profile "$PROFILE" --target "$TRIPLE" $FEATURES_ARGS $BUILD_STD_ARGS
    OUT_DIR="$ROOT/npm/android-arm64/prebuilds/android-arm64"
    mkdir -p "$OUT_DIR"
    cp "$ARTIFACT" "$OUT_DIR/$OUT_NAME"
    "$NDK_BIN/llvm-strip" --strip-all "$OUT_DIR/$OUT_NAME"
    ;;
  win32-x64)
    TRIPLE="x86_64-pc-windows-msvc"
    ARTIFACT="target/$TRIPLE/$PROFILE/bare_player_native.dll"
    WIN_FLAGS="-Z location-detail=none -Z fmt-debug=none $REMAP_FLAGS"
    export RUSTFLAGS="$WIN_FLAGS -C link-arg=/OPT:REF -C link-arg=/OPT:ICF -C link-arg=/DEBUG:NONE"
    cargo build --profile "$PROFILE" --target "$TRIPLE" $FEATURES_ARGS
    OUT_DIR="$ROOT/npm/win32-x64/prebuilds/win32-x64"
    mkdir -p "$OUT_DIR"
    cp "$ARTIFACT" "$OUT_DIR/$OUT_NAME"
    ;;
  *)
    echo "Unsupported target: $TARGET_KEY" >&2
    exit 1
    ;;
esac

OUT_FILE="$OUT_DIR/$OUT_NAME"
if [ -n "${HOME:-}" ] && command -v strings >/dev/null 2>&1; then
  HOME_CHECK="$HOME"
  if command -v cygpath >/dev/null 2>&1; then
    HOME_CHECK="$(cygpath -w "$HOME")"
  fi
  if strings "$OUT_FILE" | grep -F "$HOME_CHECK" >/dev/null 2>&1; then
    echo "FAIL: local home path leaked into $OUT_FILE" >&2
    exit 1
  fi
fi
ls -lh "$OUT_FILE"
echo "OK: $OUT_FILE built and verified clean"
