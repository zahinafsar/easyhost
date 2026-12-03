#!/bin/sh
set -eu

REPO="zahinafsar/easyhost"
INSTALL_DIR="$HOME/.reverhost/bin"

tmp=""
pid=""

if [ -t 2 ]; then
  tty=1
  bold="$(printf '\033[1m')"
  dim="$(printf '\033[2m')"
  green="$(printf '\033[32m')"
  cyan="$(printf '\033[36m')"
  red="$(printf '\033[31m')"
  reset="$(printf '\033[0m')"
else
  tty=0
  bold=""
  dim=""
  green=""
  cyan=""
  red=""
  reset=""
fi

say() {
  printf '%s\n' "$*" >&2
}

ok() {
  printf '  %s✓%s %s\n' "$green" "$reset" "$*" >&2
}

fail() {
  if [ "$tty" = 1 ]; then
    printf '\r\033[2K\033[?25h' >&2
  fi
  printf '  %s✗ %s%s\n' "$red" "$1" "$reset" >&2
  exit 1
}

cleanup() {
  if [ -n "$pid" ]; then
    kill "$pid" 2>/dev/null || true
  fi
  if [ -n "$tmp" ]; then
    rm -rf "$tmp"
  fi
  if [ "$tty" = 1 ]; then
    printf '\033[?25h' >&2
  fi
}

trap cleanup EXIT
trap 'exit 130' INT TERM

need() {
  command -v "$1" >/dev/null 2>&1 || fail "$1 is required"
}

need uname
need mkdir
need chmod
need awk

if command -v curl >/dev/null 2>&1; then
  fetcher="curl"
elif command -v wget >/dev/null 2>&1; then
  fetcher="wget"
else
  fail "curl or wget is required"
fi

download() {
  if [ "$fetcher" = "curl" ]; then
    curl -fsSL "$1" -o "$2"
  else
    wget -qO "$2" "$1"
  fi
}

remote_size() {
  curl -fsSLI "$1" 2>/dev/null | tr -d '\r' | awk 'tolower($1) == "content-length:" { n = $2 } END { print n + 0 }'
}

frame() {
  case $(($1 % 10)) in
    0) printf '⠋' ;;
    1) printf '⠙' ;;
    2) printf '⠹' ;;
    3) printf '⠸' ;;
    4) printf '⠼' ;;
    5) printf '⠴' ;;
    6) printf '⠦' ;;
    7) printf '⠧' ;;
    8) printf '⠇' ;;
    *) printf '⠏' ;;
  esac
}

draw() {
  if [ -f "$3" ]; then
    size="$(wc -c <"$3" | tr -d ' ')"
  else
    size=0
  fi
  bar="$(awk -v s="$size" -v t="$4" -v i="$1" -v w=30 -v g="$green" -v d="$dim" -v r="$reset" 'BEGIN {
    mb = s / 1048576
    if (t > 0 && s <= t) {
      p = s / t
      f = int(p * w)
      full = ""
      for (k = 0; k < f; k++) full = full "█"
      rest = ""
      for (k = f; k < w; k++) rest = rest "░"
      printf "%s%s%s%s%s%s %3d%%  %s%.1f / %.1f MB%s", g, full, r, d, rest, r, p * 100, d, mb, t / 1048576, r
    } else {
      span = 8
      pos = i % (2 * (w - span))
      if (pos >= w - span) pos = 2 * (w - span) - pos
      track = ""
      for (k = 0; k < w; k++) {
        if (k >= pos && k < pos + span) track = track g "█" r
        else track = track d "░" r
      }
      printf "%s  %s%.1f MB%s", track, d, mb, r
    }
  }')"
  printf '\r\033[2K  %s%s%s %s  %s' "$cyan" "$(frame "$1")" "$reset" "$2" "$bar" >&2
}

download_with_progress() {
  if [ "$tty" = 0 ] || [ "$fetcher" != "curl" ]; then
    say "  Downloading $3"
    download "$1" "$2"
    return
  fi
  total="$(remote_size "$1")"
  curl -fsSL "$1" -o "$2" &
  pid=$!
  printf '\033[?25l' >&2
  i=0
  while kill -0 "$pid" 2>/dev/null; do
    draw "$i" "$3" "$2" "$total"
    i=$((i + 1))
    sleep 0.08 2>/dev/null || sleep 1
  done
  status=0
  wait "$pid" || status=$?
  pid=""
  printf '\r\033[2K\033[?25h' >&2
  return "$status"
}

os="$(uname -s)"
arch="$(uname -m)"

case "$os" in
  Darwin)
    os="darwin"
    os_label="macOS"
    ;;
  Linux)
    os="linux"
    os_label="Linux"
    ;;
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

asset="rever-$os-$arch$suffix"

if [ "$#" -gt 0 ]; then
  base="https://github.com/$REPO/releases/download/cli-v$1"
else
  base="https://github.com/$REPO/releases/latest/download"
fi

say ""
say "  ${bold}Reverhost CLI${reset} ${dim}installer${reset}"
say ""
ok "Detected $os_label $arch$suffix"

tmp="$(mktemp -d)"

download_with_progress "$base/$asset" "$tmp/rever" "Downloading $asset" || fail "download failed: $base/$asset"
size_mb="$(awk -v s="$(wc -c <"$tmp/rever" | tr -d ' ')" 'BEGIN { printf "%.1f", s / 1048576 }')"
ok "Downloaded $asset ${dim}($size_mb MB)${reset}"

download "$base/checksums.txt" "$tmp/checksums.txt" || fail "download failed: $base/checksums.txt"
expected="$(grep " $asset\$" "$tmp/checksums.txt" | cut -d ' ' -f 1)"
[ -n "$expected" ] || fail "no checksum for $asset"
if command -v sha256sum >/dev/null 2>&1; then
  actual="$(sha256sum "$tmp/rever" | cut -d ' ' -f 1)"
elif command -v shasum >/dev/null 2>&1; then
  actual="$(shasum -a 256 "$tmp/rever" | cut -d ' ' -f 1)"
else
  fail "sha256sum or shasum is required"
fi
[ "$expected" = "$actual" ] || fail "checksum mismatch for $asset"
ok "Verified checksum"

mkdir -p "$INSTALL_DIR"
chmod +x "$tmp/rever"
mv "$tmp/rever" "$INSTALL_DIR/rever"
rm -f "$INSTALL_DIR/ezhst"

version=""
if version_output="$("$INSTALL_DIR/rever" --version 2>/dev/null)"; then
  version=" $version_output"
fi
ok "Installed rever$version ${dim}to $INSTALL_DIR/rever${reset}"

path_line=""
case ":$PATH:" in
  *":$INSTALL_DIR:"*) ;;
  *)
    path_line="export PATH=\"$INSTALL_DIR:\$PATH\""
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
        path_line="fish_add_path $INSTALL_DIR"
        profile="$HOME/.config/fish/config.fish"
        ;;
      *) profile="$HOME/.profile" ;;
    esac
    mkdir -p "$(dirname "$profile")"
    if ! grep -qsF "$path_line" "$profile"; then
      printf '\n%s\n' "$path_line" >>"$profile"
    fi
    ok "Added $INSTALL_DIR to PATH ${dim}in $profile${reset}"
    ;;
esac

say ""
if [ -n "$path_line" ]; then
  say "  Open a new terminal, or run:"
  say "    ${cyan}$path_line${reset}"
  say ""
fi
say "  Next: ${cyan}rever skill install${reset} ${dim}or${reset} ${cyan}rever --help${reset}"
say ""
