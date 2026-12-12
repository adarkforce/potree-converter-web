#!/usr/bin/env bash
# Builds native/points into the module that the demo's workers make points with. Needs Rust: rustup gets the right version.
set -euo pipefail
cd "$(dirname "$0")/../native/points"
# The places of the sources end up in the module: the same on every computer.
export RUSTFLAGS="--remap-path-prefix=${CARGO_HOME:-$HOME/.cargo}=/cargo --remap-path-prefix=$PWD=/points -C target-feature=+simd128"
cargo build --release --locked --target wasm32-unknown-unknown
cp target/wasm32-unknown-unknown/release/points.wasm ../../app/src/points/points.wasm
# Each kind of computer puts the functions in another order. What can be compared are the sources it was made from. The module itself is in the list too: app/test/decoder.test.ts checks that both were committed together.
cd ../..
LC_ALL=C shasum -a 256 native/points/Cargo.* native/points/rust-toolchain.toml native/points/src/*.rs scripts/build-points.sh app/src/points/points.wasm > app/src/points/points.sources
ls -l app/src/points/points.wasm
