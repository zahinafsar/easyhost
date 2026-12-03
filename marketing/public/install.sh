#!/bin/sh
set -eu

REPO="zahinafsar/easyhost"
INSTALL_DIR="$HOME/.reverhost/bin"

fail() {
  echo "error: $1" >&2
  exit 1
}

need() {
  command -v "$1" >/dev/null 2>&1 || fail "$1 is required"
}

need uname
need mkdir
need chmod

if command -v curl >/dev/null 2>&1; then
  download() { curl -fsSL "$1" -o "$2"; }
elif command -v wget >/dev/null 2>&1; then
  download() { wget -qO "$2" "$1"; }
else
  fail "curl or wget is required"
fi

os="$(uname -s)"
arch="$(uname -m)"

case "$os" in
  Darwin) os="darwin" ;;
  Linux) os="linux" ;;
  *) fail "unsupported operating system: $os (on Windows run: irm https://reverhost.com/install.ps1 | iex)" ;;
esac

case "$arch" in
  x86_64 | amd64) arch="x64" ;;
  arm64 | aarch64) arch="arm64" ;;
  *) fail "unsupported architecture: $arch" ;;
esac

if [ "$os" = "darwin" ] && [ "$arch" = "x64" ]; then
  if [ "$(sysctl -n sysctl.proc_translated 2>/dev/null)" = "1" ]; then
    arch="arm64"
  fi
fi

suffix=""
if [ "$os" = "linux" ]; then
  if ls /lib/ld-musl-* >/dev/null 2>&1 || (ldd --version 2>&1 | grep -qi musl); then
    suffix="-musl"
  fi
fi

asset="ezhst-$os-$arch$suffix"

if [ "$#" -gt 0 ]; then
  base="https://github.com/$REPO/releases/download/cli-v$1"
else
  base="https://github.com/$REPO/releases/latest/download"
fi

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

echo "Downloading $asset"
download "$base/$asset" "$tmp/ezhst" || fail "download failed: $base/$asset"
download "$base/checksums.txt" "$tmp/checksums.txt" || fail "download failed: $base/checksums.txt"

expected="$(grep " $asset\$" "$tmp/checksums.txt" | cut -d ' ' -f 1)"
[ -n "$expected" ] || fail "no checksum for $asset"
if command -v sha256sum >/dev/null 2>&1; then
  actual="$(sha256sum "$tmp/ezhst" | cut -d ' ' -f 1)"
elif command -v shasum >/dev/null 2>&1; then
  actual="$(shasum -a 256 "$tmp/ezhst" | cut -d ' ' -f 1)"
else
  fail "sha256sum or shasum is required"
fi
[ "$expected" = "$actual" ] || fail "checksum mismatch for $asset"

mkdir -p "$INSTALL_DIR"
chmod +x "$tmp/ezhst"
mv "$tmp/ezhst" "$INSTALL_DIR/ezhst"

echo "Installed ezhst to $INSTALL_DIR/ezhst"

case ":$PATH:" in
  *":$INSTALL_DIR:"*) ;;
  *)
    line="export PATH=\"$INSTALL_DIR:\$PATH\""
    profile=""
    shell_name=""
    if [ -n "${SHELL+set}" ]; then
      shell_name="$(basename "$SHELL")"
    fi
    case "$shell_name" in
      zsh) profile="$HOME/.zshrc" ;;
      bash)
        if [ "$os" = "darwin" ]; then
          profile="$HOME/.bash_profile"
        else
          profile="$HOME/.bashrc"
        fi
        ;;
      fish)
        line="fish_add_path $INSTALL_DIR"
        profile="$HOME/.config/fish/config.fish"
        ;;
      *) profile="$HOME/.profile" ;;
    esac
    mkdir -p "$(dirname "$profile")"
    if ! grep -qsF "$line" "$profile"; then
      printf '\n%s\n' "$line" >>"$profile"
    fi
    echo "Added $INSTALL_DIR to PATH in $profile. Open a new terminal, or run:"
    echo "  $line"
    ;;
esac

echo "Run: ezhst --help"
