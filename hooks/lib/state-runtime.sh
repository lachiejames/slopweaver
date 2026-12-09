# shellcheck shell=bash
# A home's RUNTIME directory, found from bash exactly as `homeRuntimeDir` (`src/stateRuntime.ts`) finds it, for a
# reader that must start no node (`hooks/lib/seat-pass.sh`).
#
# THE DIRECTORY: `<parent>/slopweaver-<uid>/<key>`, where `<parent>` is `$SLOPWEAVER_RUNTIME_ROOT` when set and
# non-empty, else `/tmp`, `<uid>` is the real user id (bash's `$UID`, what node's `process.getuid()` returns), and
# `<key>` is the first 32 hex characters of the SHA-256 of the home's real path. Spelled with the parent as given,
# never resolved, because the TypeScript joins it as given: on macOS that is `/tmp/...`, not `/private/tmp/...`.
#
# READ ONLY. The TypeScript MAKES the directory; this never creates anything, and answers a miss (exit 1) wherever
# the TypeScript refuses, and on any further doubt: a home with no real path (a relative one is resolved against the
# working directory, as `realpathSync` resolves it), a hash that is not 64 lowercase hex, either directory absent, a
# link, not a directory or not this user's own, a per-user root open to group or other, and a per-user root inside
# the home. `/tmp` is shared, so ownership and the mode are what keep another user's planted directory from being read
# as ours; the inside-the-home refusal keeps the home's own process-lifetime state out of it, as the TypeScript does.
#
# The one known divergence misses rather than mis-keys: on a case-insensitive volume, a home spelled in the wrong
# case resolves through `pwd -P` to its on-disk case, while node's `realpathSync` keeps the case it was given, so
# the two keys differ and the reader misses into the full check. A home whose real path ends in a newline loses it
# to command substitution, the same safe miss.
#
# Cost: two subshells for the home's and the root's real paths, one exec of `stat`, and one exec of `/sbin/sha256`
# (current macOS), else a `sha256sum` pipeline (Linux), else `shasum -a 256` (a macOS without `/sbin/sha256`, at a
# perl start); with none of them it misses.
# bash 3.2 (macOS `/bin/bash`); every character class is spelled out, never a range, for the locale reason
# `seat-pass.sh` gives.

STATE_RUNTIME_HEX='0123456789'"abcdef"

# state_runtime_resolve <home> — set STATE_RUNTIME_DIR to the home's runtime directory and exit 0, else exit 1 with
# STATE_RUNTIME_DIR empty. A variable rather than output, so a caller pays no extra subshell for it.
state_runtime_resolve() {
  STATE_RUNTIME_DIR=""
  local home="${1:-}"
  [ -n "$home" ] || return 1
  local real=""
  real="$(cd -P -- "$home" 2>/dev/null && pwd -P)" || return 1
  case "$real" in /*) ;; *) return 1 ;; esac

  local digest=""
  if [ -x /sbin/sha256 ]; then
    digest="$(/sbin/sha256 -q -s "$real" 2>/dev/null)" || return 1
  elif command -v sha256sum >/dev/null 2>&1; then
    digest="$(printf '%s' "$real" | sha256sum 2>/dev/null)" || return 1
    digest="${digest%% *}"
  elif command -v shasum >/dev/null 2>&1; then
    digest="$(printf '%s' "$real" | shasum -a 256 2>/dev/null)" || return 1
    digest="${digest%% *}"
  else
    return 1
  fi
  [[ $digest =~ ^[${STATE_RUNTIME_HEX}]{64}$ ]] || return 1

  local parent="${SLOPWEAVER_RUNTIME_ROOT:-}"
  [ -n "$parent" ] || parent="/tmp"
  local root="$parent/slopweaver-$UID"
  local directory="$root/${digest:0:32}"
  local each
  for each in "$root" "$directory"; do
    if [ -L "$each" ] || ! [ -d "$each" ] || ! [ -O "$each" ]; then
      return 1
    fi
  done
  # The per-user root open to group or other is refused, as `userRuntimeRoot` refuses it: its last two octal digits
  # must both be 0. One exec of `stat`, paid only once every cheaper check has passed.
  local mode=""
  mode="$(stat -f '%Lp' -- "$root" 2>/dev/null)" || mode="$(stat -c '%a' -- "$root" 2>/dev/null)" || return 1
  [[ $mode =~ ^[01234567]+$ ]] || return 1
  case "$mode" in *00) ;; *) return 1 ;; esac
  # A per-user root inside the home (a `$SLOPWEAVER_RUNTIME_ROOT` under it) is refused, as `homeRuntimeDir` refuses
  # it: measured on real paths, and a home of `/` contains everything.
  local real_root=""
  real_root="$(cd -P -- "$root" 2>/dev/null && pwd -P)" || return 1
  [ "$real" != "/" ] || return 1
  case "$real_root/" in "$real"/*) return 1 ;; esac
  STATE_RUNTIME_DIR="$directory"
  return 0
}

# state_runtime_dir <home> — print the home's runtime directory and exit 0, else print nothing and exit 1.
state_runtime_dir() {
  state_runtime_resolve "${1:-}" || return 1
  printf '%s\n' "$STATE_RUNTIME_DIR"
}
