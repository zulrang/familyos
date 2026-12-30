#!/bin/sh
set -eu

dir=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)
tla_tool="http:tla2tools[url=https://github.com/tlaplus/tlaplus/releases/download/v1.7.4/tla2tools.jar,checksum=sha256:936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88]@1.7.4"
java_tool="java@temurin-25"

tmp=$(mktemp -d "${TMPDIR:-/tmp}/bounty-tlc.XXXXXX")
trap 'rm -rf "$tmp"' EXIT INT TERM

if [ -n "${TLA2TOOLS:-}" ]; then
  jar=$TLA2TOOLS
  java_bin=${JAVA:-java}
else
  if ! command -v mise >/dev/null 2>&1; then
    echo "check.sh: mise is required (or set TLA2TOOLS and JAVA)." >&2
    exit 2
  fi
  if ! jar_dir=$(mise where "$tla_tool" 2>/dev/null) || ! java_bin=$(mise which java --tool "$java_tool" 2>/dev/null); then
    mise install "$java_tool" "$tla_tool" >&2
    jar_dir=$(mise where "$tla_tool")
    java_bin=$(mise which java --tool "$java_tool")
  fi
  jar="$jar_dir/tla2tools.jar"
  if [ -n "${JAVA:-}" ]; then
    java_bin=$JAVA
  fi
fi

exec "$java_bin" \
  -XX:+UseParallelGC \
  "-Djava.io.tmpdir=$tmp" \
  "-DTLA-Library=$dir" \
  -Dstdout.encoding=UTF-8 \
  -Dstderr.encoding=UTF-8 \
  -cp "$jar" \
  tlc2.TLC \
  -workers 1 \
  -fp 0 \
  -lncheck final \
  -metadir "$tmp" \
  -config "$dir/BountyLifecycle.cfg" \
  "$dir/BountyLifecycle.tla"
