#!/bin/sh
# Rebuild web/engine/kernels.wasm (needs clang and wasm-ld). The result is committed.
cd "$(dirname "$0")/.." || exit 1
clang --target=wasm32 -msimd128 -mbulk-memory -O3 -nostdlib -ffreestanding \
  -Wl,--no-entry -Wl,--export=__heap_base -Wl,--strip-all -Wl,-z,stack-size=16384 \
  kernels/kernels.c -o web/engine/kernels.wasm && ls -l web/engine/kernels.wasm
