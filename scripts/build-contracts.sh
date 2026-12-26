#!/bin/sh
# Build both contracts and copy the wasm to contracts/wasm/, the files that are deployed and tested.
# Needs the Stellar CLI 30: soroban-sdk 30 refuses to build a contract without it.
set -eu
cd "$(dirname "$0")/../contracts"
stellar contract build --locked
mkdir -p wasm
cp target/wasm32v1-none/release/good_faith_inbox.wasm target/wasm32v1-none/release/deposit_slot.wasm wasm/
