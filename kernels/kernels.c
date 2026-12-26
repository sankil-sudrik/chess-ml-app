/* The only heavy parts of the network: 3x3 convolution, 1x1 convolution and
 * matrix * vector, written with WebAssembly SIMD. Boards are [channel][64]. */
#include <wasm_simd128.h>

#define EXPORT(name) __attribute__((export_name(#name)))

/* out[o] = relu(b[o] + sum_i w[o][i] * in[i]) with zero padding.
 * pad: scratch of ci * 100 floats. relu is optional. */
EXPORT(conv3) void conv3(const float *in, const float *w, const float *b, float *out,
                         float *pad, int ci, int co, int relu) {
  __builtin_memset(pad, 0, (unsigned long)ci * 100 * sizeof(float));
  for (int i = 0; i < ci; i++)
    for (int r = 0; r < 8; r++) {
      const float *s = in + i * 64 + r * 8;
      float *d = pad + i * 100 + (r + 1) * 10 + 1;
      wasm_v128_store(d, wasm_v128_load(s));
      wasm_v128_store(d + 4, wasm_v128_load(s + 4));
    }
  const v128_t zero = wasm_f32x4_const_splat(0.0f);
  for (int o = 0; o < co; o++) {
    for (int r = 0; r < 8; r++) {
      v128_t lo = wasm_f32x4_splat(b[o]), hi = lo;
      const float *k = w + (long)o * ci * 9;
      const float *p = pad + r * 10;
      for (int i = 0; i < ci; i++, k += 9, p += 100)
        for (int y = 0; y < 3; y++)
          for (int x = 0; x < 3; x++) {
            v128_t c = wasm_v128_load32_splat(k + y * 3 + x);
            const float *q = p + y * 10 + x;
            lo = wasm_f32x4_add(lo, wasm_f32x4_mul(c, wasm_v128_load(q)));
            hi = wasm_f32x4_add(hi, wasm_f32x4_mul(c, wasm_v128_load(q + 4)));
          }
      if (relu) { lo = wasm_f32x4_max(lo, zero); hi = wasm_f32x4_max(hi, zero); }
      wasm_v128_store(out + o * 64 + r * 8, lo);
      wasm_v128_store(out + o * 64 + r * 8 + 4, hi);
    }
  }
}

EXPORT(conv1) void conv1(const float *in, const float *w, const float *b, float *out, int ci, int co) {
  for (int o = 0; o < co; o++)
    for (int s = 0; s < 64; s += 8) {
      v128_t lo = wasm_f32x4_splat(b[o]), hi = lo;
      for (int i = 0; i < ci; i++) {
        v128_t c = wasm_v128_load32_splat(w + (long)o * ci + i);
        lo = wasm_f32x4_add(lo, wasm_f32x4_mul(c, wasm_v128_load(in + i * 64 + s)));
        hi = wasm_f32x4_add(hi, wasm_f32x4_mul(c, wasm_v128_load(in + i * 64 + s + 4)));
      }
      wasm_v128_store(out + o * 64 + s, lo);
      wasm_v128_store(out + o * 64 + s + 4, hi);
    }
}

/* y = b + W x */
EXPORT(linear) void linear(const float *w, const float *b, const float *x, float *y, int rows, int cols) {
  for (int r = 0; r < rows; r++) {
    const float *k = w + (long)r * cols;
    v128_t acc = wasm_f32x4_const_splat(0.0f);
    int c = 0;
    for (; c + 4 <= cols; c += 4)
      acc = wasm_f32x4_add(acc, wasm_f32x4_mul(wasm_v128_load(k + c), wasm_v128_load(x + c)));
    float t = wasm_f32x4_extract_lane(acc, 0) + wasm_f32x4_extract_lane(acc, 1) +
              wasm_f32x4_extract_lane(acc, 2) + wasm_f32x4_extract_lane(acc, 3) + b[r];
    for (; c < cols; c++) t += k[c] * x[c];
    y[r] = t;
  }
}

/* x = relu(x + y) */
EXPORT(add_relu) void add_relu(float *x, const float *y, int n) {
  const v128_t zero = wasm_f32x4_const_splat(0.0f);
  for (int i = 0; i < n; i += 4)
    wasm_v128_store(x + i, wasm_f32x4_max(wasm_f32x4_add(wasm_v128_load(x + i), wasm_v128_load(y + i)), zero));
}
