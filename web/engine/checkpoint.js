/* Reads a PyTorch checkpoint (.pt) without PyTorch.
 *
 * A .pt file is an uncompressed zip: data.pkl describes the tensors and data/N
 * holds the raw numbers. Only the few pickle operations and types needed for a
 * dictionary of tensors are accepted; nothing in the file is ever executed. */
(function (root) {
  'use strict';

  const utf8 = new TextDecoder();

  function fail(message) { throw new Error('checkpoint.pt: ' + message); }

  // ---------------------------------------------------------------- zip
  function readZip(buffer) {
    const view = new DataView(buffer);
    const bytes = new Uint8Array(buffer);
    let end = -1;
    for (let i = buffer.byteLength - 22; i >= Math.max(0, buffer.byteLength - 65557); i -= 1) {
      if (view.getUint32(i, true) === 0x06054b50) { end = i; break; }
    }
    if (end < 0) fail('not a PyTorch checkpoint file (zip format expected)');
    const count = view.getUint16(end + 10, true);
    let p = view.getUint32(end + 16, true);
    const files = new Map();
    for (let n = 0; n < count; n += 1) {
      if (view.getUint32(p, true) !== 0x02014b50) fail('damaged file list');
      const method = view.getUint16(p + 10, true);
      const size = view.getUint32(p + 24, true);
      const nameLen = view.getUint16(p + 28, true);
      const skip = view.getUint16(p + 30, true) + view.getUint16(p + 32, true);
      const local = view.getUint32(p + 42, true);
      const name = utf8.decode(bytes.subarray(p + 46, p + 46 + nameLen));
      const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
      if (method !== 0) fail('compressed checkpoints are not supported');
      if (start + size > buffer.byteLength) fail('the file is cut off');
      files.set(name, { start: start, size: size });
      p += 46 + nameLen + skip;
    }
    return files;
  }

  // ------------------------------------------------------------- pickle
  const STORAGES = {
    FloatStorage: 4, HalfStorage: 2, BFloat16Storage: 2, DoubleStorage: 8, LongStorage: 8,
    IntStorage: 4, ShortStorage: 2, CharStorage: 1, ByteStorage: 1, BoolStorage: 1
  };
  const MARK = { mark: true };

  function readPickle(buffer, entry, storageOf) {
    const view = new DataView(buffer, entry.start, entry.size);
    const bytes = new Uint8Array(buffer, entry.start, entry.size);
    const stack = [];
    const memo = new Map();
    let p = 0;

    const text = (n) => { const s = utf8.decode(bytes.subarray(p, p + n)); p += n; return s; };
    const line = () => { const e = bytes.indexOf(10, p); const s = utf8.decode(bytes.subarray(p, e)); p = e + 1; return s; };
    const toMark = () => {
      const at = stack.lastIndexOf(MARK);
      if (at < 0) fail('damaged data');
      const items = stack.splice(at);
      items.shift();
      return items;
    };
    const top = () => stack[stack.length - 1];
    const long = (n) => {
      let v = 0n;
      for (let i = n - 1; i >= 0; i -= 1) v = (v << 8n) | BigInt(bytes[p + i]);
      if (n && bytes[p + n - 1] & 0x80) v -= 1n << BigInt(8 * n);
      p += n;
      return Number(v);
    };
    const setItems = (target, items) => {
      if (!(target instanceof Map)) fail('unexpected content');
      for (let i = 0; i < items.length; i += 2) target.set(items[i], items[i + 1]);
    };
    const global = (module, name) => {
      const full = module + '.' + name;
      if (full === 'collections.OrderedDict') return { call: () => new Map() };
      if (full === 'torch._utils._rebuild_tensor_v2') {
        return { call: (a) => ({ tensor: true, storage: a[0], offset: a[1], shape: a[2], stride: a[3] }) };
      }
      if (full === 'torch._utils._rebuild_parameter') return { call: (a) => a[0] };
      if (module === 'torch' && Object.prototype.hasOwnProperty.call(STORAGES, name)) return { storage: name };
      return fail('contains a type that is not allowed: ' + full);
    };

    for (;;) {
      if (p >= bytes.length) fail('damaged data');
      const op = bytes[p]; p += 1;
      switch (op) {
        case 0x80: p += 1; break;                                     // PROTO
        case 0x95: p += 8; break;                                     // FRAME
        case 0x2e: return stack.pop();                                // STOP
        case 0x28: stack.push(MARK); break;                           // MARK
        case 0x30: stack.pop(); break;                                // POP
        case 0x4e: stack.push(null); break;                           // NONE
        case 0x88: stack.push(true); break;
        case 0x89: stack.push(false); break;
        case 0x7d: stack.push(new Map()); break;                      // EMPTY_DICT
        case 0x5d: stack.push([]); break;                             // EMPTY_LIST
        case 0x29: stack.push([]); break;                             // EMPTY_TUPLE
        case 0x4a: stack.push(view.getInt32(p, true)); p += 4; break; // BININT
        case 0x4b: stack.push(bytes[p]); p += 1; break;               // BININT1
        case 0x4d: stack.push(view.getUint16(p, true)); p += 2; break;
        case 0x8a: { const n = bytes[p]; p += 1; stack.push(long(n)); break; }
        case 0x47: stack.push(view.getFloat64(p, false)); p += 8; break;
        case 0x58: { const n = view.getUint32(p, true); p += 4; stack.push(text(n)); break; }
        case 0x8c: { const n = bytes[p]; p += 1; stack.push(text(n)); break; }
        case 0x63: { const m = line(); stack.push(global(m, line())); break; }
        case 0x93: { const n = stack.pop(); stack.push(global(stack.pop(), n)); break; }
        case 0x71: memo.set(bytes[p], top()); p += 1; break;          // BINPUT
        case 0x72: memo.set(view.getUint32(p, true), top()); p += 4; break;
        case 0x94: memo.set(memo.size, top()); break;                 // MEMOIZE
        case 0x68: stack.push(memo.get(bytes[p])); p += 1; break;     // BINGET
        case 0x6a: stack.push(memo.get(view.getUint32(p, true))); p += 4; break;
        case 0x85: stack.push([stack.pop()]); break;
        case 0x86: stack.push(stack.splice(-2)); break;
        case 0x87: stack.push(stack.splice(-3)); break;
        case 0x74: stack.push(toMark()); break;                       // TUPLE
        case 0x61: { const v = stack.pop(); top().push(v); break; }   // APPEND
        case 0x65: { const items = toMark(); top().push(...items); break; }
        case 0x73: { const items = stack.splice(-2); setItems(top(), items); break; }
        case 0x75: { const items = toMark(); setItems(top(), items); break; }
        case 0x51: stack.push(storageOf(stack.pop())); break;         // BINPERSID
        case 0x52: {                                                  // REDUCE
          const args = stack.pop();
          const fn = stack.pop();
          if (!fn || !fn.call) fail('unexpected content');
          stack.push(fn.call(args));
          break;
        }
        case 0x62: stack.pop(); break;                                // BUILD: extra attributes, ignored
        default: fail('unsupported content (code ' + op + ')');
      }
    }
  }

  // ------------------------------------------------------------ tensors
  function half(h) {
    const e = (h >> 10) & 31;
    const f = h & 1023;
    const s = h & 0x8000 ? -1 : 1;
    if (e === 0) return s * f * 2 ** -24;
    if (e === 31) return f ? NaN : s * Infinity;
    return s * (1 + f / 1024) * 2 ** (e - 15);
  }

  function readTensor(buffer, t) {
    const size = t.shape.reduce((a, b) => a * b, 1);
    let expected = 1;
    for (let i = t.shape.length - 1; i >= 0; i -= 1) {
      if (t.shape[i] !== 1 && t.stride[i] !== expected) fail('unsupported tensor layout');
      expected *= t.shape[i];
    }
    const kind = t.storage.kind;
    const width = STORAGES[kind];
    if (t.offset < 0 || (t.offset + size) * width > t.storage.size) fail('tensor data is cut off');
    const from = t.storage.start + t.offset * width;
    const raw = buffer.slice(from, from + size * width);
    if (kind === 'FloatStorage') return new Float32Array(raw);
    if (kind === 'DoubleStorage') return Float32Array.from(new Float64Array(raw));
    if (kind === 'HalfStorage') return Float32Array.from(new Uint16Array(raw), half);
    if (kind === 'BFloat16Storage') return new Float32Array(Uint32Array.from(new Uint16Array(raw), (v) => v << 16).buffer);
    return null; // integer counters are not used by the network
  }

  /* ArrayBuffer -> Map(name -> { shape, data: Float32Array }) */
  function readCheckpoint(buffer) {
    const files = readZip(buffer);
    let pickleName = null;
    files.forEach((_v, name) => { if (name === 'data.pkl' || name.endsWith('/data.pkl')) pickleName = name; });
    if (!pickleName) fail('not a PyTorch checkpoint file');
    const prefix = pickleName.slice(0, -'data.pkl'.length);
    const order = files.get(prefix + 'byteorder');
    if (order && utf8.decode(new Uint8Array(buffer, order.start, order.size)).trim() === 'big') fail('big-endian files are not supported');

    const loaded = readPickle(buffer, files.get(pickleName), function (id) {
      const entry = Array.isArray(id) && id[0] === 'storage' && id[1] && files.get(prefix + 'data/' + id[2]);
      if (!entry) return fail('missing tensor data');
      return { kind: id[1].storage, start: entry.start, size: entry.size };
    });
    if (!(loaded instanceof Map)) fail('must contain a model_state_dict (or be a raw state dict)');
    const state = loaded.has('model_state_dict') ? loaded.get('model_state_dict') : loaded;
    if (!(state instanceof Map) || !state.size) fail('has an empty or invalid model_state_dict');
    const tensors = new Map();
    state.forEach((value, name) => {
      if (typeof name !== 'string' || !value || !value.tensor) fail('state dict must map names to tensors');
      const data = readTensor(buffer, value);
      if (data) tensors.set(name, { shape: value.shape, data: data });
    });
    return tensors;
  }

  root.readCheckpoint = readCheckpoint;
})(typeof self !== 'undefined' ? self : globalThis);
