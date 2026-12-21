/**
 * Venera Convert 的同步哈希实现。
 *
 * Venera 文档里 Convert.md5/sha1/sha256/sha512/hmac/hmacString 全部是
 * 同步返回（ArrayBuffer / string），源代码直接把结果塞进 headers 等处。
 * WebCrypto 的 digest/sign 是异步的，返回 Promise 会被源当字符串用
 * （拷贝漫画的 x-auth-signature 就是这样变成 {} 导致 Rust 报错），
 * 所以这里用纯 JS 同步实现，输入规模是签名/摘要级别，性能足够。
 */

type Bytes = Uint8Array;

const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));
const rotl = (x: number, n: number) => (x << n) | (x >>> (32 - n));

function padMdStyle(data: Bytes, littleEndianLength: boolean): Bytes {
  const bitLen = data.length * 8;
  const total = (((data.length + 9 + 63) >> 6) << 6);
  const out = new Uint8Array(total);
  out.set(data);
  out[data.length] = 0x80;
  const view = new DataView(out.buffer);
  if (littleEndianLength) {
    view.setUint32(total - 8, bitLen >>> 0, true);
    view.setUint32(total - 4, Math.floor(bitLen / 2 ** 32), true);
  } else {
    view.setUint32(total - 8, Math.floor(bitLen / 2 ** 32), false);
    view.setUint32(total - 4, bitLen >>> 0, false);
  }
  return out;
}

function wordsToBytes(words: number[], littleEndian = false): Bytes {
  const out = new Uint8Array(words.length * 4);
  const view = new DataView(out.buffer);
  words.forEach((w, i) => view.setUint32(i * 4, w >>> 0, littleEndian));
  return out;
}

/* ---------------- MD5 ---------------- */

const MD5_S = [
  7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
  5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
  4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
  6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
];
const MD5_K = Array.from({ length: 64 }, (_, i) =>
  Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32));

export function md5(data: Bytes): Bytes {
  const msg = padMdStyle(data, true);
  const view = new DataView(msg.buffer);
  let [a0, b0, c0, d0] = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476];
  for (let off = 0; off < msg.length; off += 64) {
    const m = Array.from({ length: 16 }, (_, i) => view.getUint32(off + i * 4, true));
    let [a, b, c, d] = [a0, b0, c0, d0];
    for (let i = 0; i < 64; i++) {
      let f: number, g: number;
      if (i < 16) { f = (b & c) | (~b & d); g = i; }
      else if (i < 32) { f = (d & b) | (~d & c); g = (5 * i + 1) % 16; }
      else if (i < 48) { f = b ^ c ^ d; g = (3 * i + 5) % 16; }
      else { f = c ^ (b | ~d); g = (7 * i) % 16; }
      const tmp = d;
      d = c;
      c = b;
      b = (b + rotl((a + f + MD5_K[i] + m[g]) | 0, MD5_S[i])) | 0;
      a = tmp;
    }
    a0 = (a0 + a) | 0; b0 = (b0 + b) | 0; c0 = (c0 + c) | 0; d0 = (d0 + d) | 0;
  }
  return wordsToBytes([a0, b0, c0, d0], true);
}

/* ---------------- SHA-1 ---------------- */

export function sha1(data: Bytes): Bytes {
  const msg = padMdStyle(data, false);
  const view = new DataView(msg.buffer);
  let [h0, h1, h2, h3, h4] = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0];
  const w = new Array<number>(80);
  for (let off = 0; off < msg.length; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(off + i * 4, false);
    for (let i = 16; i < 80; i++) w[i] = rotl(w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16], 1);
    let [a, b, c, d, e] = [h0, h1, h2, h3, h4];
    for (let i = 0; i < 80; i++) {
      let f: number, k: number;
      if (i < 20) { f = (b & c) | (~b & d); k = 0x5a827999; }
      else if (i < 40) { f = b ^ c ^ d; k = 0x6ed9eba1; }
      else if (i < 60) { f = (b & c) | (b & d) | (c & d); k = 0x8f1bbcdc; }
      else { f = b ^ c ^ d; k = 0xca62c1d6; }
      const tmp = (rotl(a, 5) + f + e + k + w[i]) | 0;
      e = d; d = c; c = rotl(b, 30); b = a; a = tmp;
    }
    h0 = (h0 + a) | 0; h1 = (h1 + b) | 0; h2 = (h2 + c) | 0;
    h3 = (h3 + d) | 0; h4 = (h4 + e) | 0;
  }
  return wordsToBytes([h0, h1, h2, h3, h4]);
}

/* ---------------- SHA-256 ---------------- */

const SHA256_K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

export function sha256(data: Bytes): Bytes {
  const msg = padMdStyle(data, false);
  const view = new DataView(msg.buffer);
  const h = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
             0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
  const w = new Array<number>(64);
  for (let off = 0; off < msg.length; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(off + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
    }
    let [a, b, c, d, e, f, g, hh] = h;
    for (let i = 0; i < 64; i++) {
      const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (hh + s1 + ch + SHA256_K[i] + w[i]) | 0;
      const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (s0 + maj) | 0;
      hh = g; g = f; f = e; e = (d + t1) | 0;
      d = c; c = b; b = a; a = (t1 + t2) | 0;
    }
    const v = [a, b, c, d, e, f, g, hh];
    for (let i = 0; i < 8; i++) h[i] = (h[i] + v[i]) | 0;
  }
  return wordsToBytes(h);
}

/* ---------------- SHA-512（BigInt） ---------------- */

const MASK64 = (1n << 64n) - 1n;
const rotr64 = (x: bigint, n: bigint) => ((x >> n) | (x << (64n - n))) & MASK64;
const SHA512_K = [
  "428a2f98d728ae22", "7137449123ef65cd", "b5c0fbcfec4d3b2f", "e9b5dba58189dbbc",
  "3956c25bf348b538", "59f111f1b605d019", "923f82a4af194f9b", "ab1c5ed5da6d8118",
  "d807aa98a3030242", "12835b0145706fbe", "243185be4ee4b28c", "550c7dc3d5ffb4e2",
  "72be5d74f27b896f", "80deb1fe3b1696b1", "9bdc06a725c71235", "c19bf174cf692694",
  "e49b69c19ef14ad2", "efbe4786384f25e3", "0fc19dc68b8cd5b5", "240ca1cc77ac9c65",
  "2de92c6f592b0275", "4a7484aa6ea6e483", "5cb0a9dcbd41fbd4", "76f988da831153b5",
  "983e5152ee66dfab", "a831c66d2db43210", "b00327c898fb213f", "bf597fc7beef0ee4",
  "c6e00bf33da88fc2", "d5a79147930aa725", "06ca6351e003826f", "142929670a0e6e70",
  "27b70a8546d22ffc", "2e1b21385c26c926", "4d2c6dfc5ac42aed", "53380d139d95b3df",
  "650a73548baf63de", "766a0abb3c77b2a8", "81c2c92e47edaee6", "92722c851482353b",
  "a2bfe8a14cf10364", "a81a664bbc423001", "c24b8b70d0f89791", "c76c51a30654be30",
  "d192e819d6ef5218", "d69906245565a910", "f40e35855771202a", "106aa07032bbd1b8",
  "19a4c116b8d2d0c8", "1e376c085141ab53", "2748774cdf8eeb99", "34b0bcb5e19b48a8",
  "391c0cb3c5c95a63", "4ed8aa4ae3418acb", "5b9cca4f7763e373", "682e6ff3d6b2b8a3",
  "748f82ee5defb2fc", "78a5636f43172f60", "84c87814a1f0ab72", "8cc702081a6439ec",
  "90befffa23631e28", "a4506cebde82bde9", "bef9a3f7b2c67915", "c67178f2e372532b",
  "ca273eceea26619c", "d186b8c721c0c207", "eada7dd6cde0eb1e", "f57d4f7fee6ed178",
  "06f067aa72176fba", "0a637dc5a2c898a6", "113f9804bef90dae", "1b710b35131c471b",
  "28db77f523047d84", "32caab7b40c72493", "3c9ebe0a15c9bebc", "431d67c49c100d4c",
  "4cc5d4becb3e42b6", "597f299cfc657e2a", "5fcb6fab3ad6faec", "6c44198c4a475817",
].map((s) => BigInt(`0x${s}`));

export function sha512(data: Bytes): Bytes {
  const bitLen = BigInt(data.length) * 8n;
  const total = (((data.length + 17 + 127) >> 7) << 7);
  const msg = new Uint8Array(total);
  msg.set(data);
  msg[data.length] = 0x80;
  const view = new DataView(msg.buffer);
  view.setBigUint64(total - 8, bitLen, false);
  let h = [
    "6a09e667f3bcc908", "bb67ae8584caa73b", "3c6ef372fe94f82b", "a54ff53a5f1d36f1",
    "510e527fade682d1", "9b05688c2b3e6c1f", "1f83d9abfb41bd6b", "5be0cd19137e2179",
  ].map((s) => BigInt(`0x${s}`));
  const w = new Array<bigint>(80);
  for (let off = 0; off < total; off += 128) {
    for (let i = 0; i < 16; i++) w[i] = view.getBigUint64(off + i * 8, false);
    for (let i = 16; i < 80; i++) {
      const s0 = rotr64(w[i - 15], 1n) ^ rotr64(w[i - 15], 8n) ^ (w[i - 15] >> 7n);
      const s1 = rotr64(w[i - 2], 19n) ^ rotr64(w[i - 2], 61n) ^ (w[i - 2] >> 6n);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) & MASK64;
    }
    let [a, b, c, d, e, f, g, hh] = h;
    for (let i = 0; i < 80; i++) {
      const s1 = rotr64(e, 14n) ^ rotr64(e, 18n) ^ rotr64(e, 41n);
      const ch = (e & f) ^ (~e & g);
      const t1 = (hh + s1 + ch + SHA512_K[i] + w[i]) & MASK64;
      const s0 = rotr64(a, 28n) ^ rotr64(a, 34n) ^ rotr64(a, 39n);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (s0 + maj) & MASK64;
      hh = g; g = f; f = e; e = (d + t1) & MASK64;
      d = c; c = b; b = a; a = (t1 + t2) & MASK64;
    }
    const v = [a, b, c, d, e, f, g, hh];
    h = h.map((x, i) => (x + v[i]) & MASK64);
  }
  const out = new Uint8Array(64);
  const ov = new DataView(out.buffer);
  h.forEach((x, i) => ov.setBigUint64(i * 8, x, false));
  return out;
}

/* ---------------- HMAC ---------------- */

const HASHES: Record<string, { fn: (d: Bytes) => Bytes; block: number }> = {
  md5: { fn: md5, block: 64 },
  sha1: { fn: sha1, block: 64 },
  sha256: { fn: sha256, block: 64 },
  sha512: { fn: sha512, block: 128 },
};

export function hashBytes(name: string, data: Bytes): Bytes {
  const h = HASHES[name.toLowerCase()];
  if (!h) throw new Error(`暂不支持的哈希算法：${name}`);
  return h.fn(data);
}

export function hmacBytes(key: Bytes, value: Bytes, hash: string): Bytes {
  const h = HASHES[hash.toLowerCase()];
  if (!h) throw new Error(`暂不支持的 HMAC 算法：${hash}`);
  let k = key;
  if (k.length > h.block) k = h.fn(k);
  const inner = new Uint8Array(h.block + value.length);
  const outerPad = new Uint8Array(h.block);
  for (let i = 0; i < h.block; i++) {
    const kb = i < k.length ? k[i] : 0;
    inner[i] = kb ^ 0x36;
    outerPad[i] = kb ^ 0x5c;
  }
  inner.set(value, h.block);
  const innerHash = h.fn(inner);
  const outer = new Uint8Array(h.block + innerHash.length);
  outer.set(outerPad);
  outer.set(innerHash, h.block);
  return h.fn(outer);
}

/* ---------------- AES 解密（ECB/CBC/CFB/OFB） ----------------
 * Venera Convert.decryptAes* 同步返回 ArrayBuffer，源在 onResponse
 * 里直接用结果当图片字节（漫蛙2Plus AES-256-CBC 加密图）。
 * 纯 JS 实现，密钥 16/24/32 字节（AES-128/192/256），PKCS7 去填充
 * （ECB/CBC）；S 盒由 GF(2^8) 求逆+仿射生成，InvMixColumns 乘法
 * 查表，避免手写大表出错。图片级输入（MB 级）性能足够。
 */

interface AesTables {
  sbox: Uint8Array;
  invSbox: Uint8Array;
  mul9: Uint8Array;
  mul11: Uint8Array;
  mul13: Uint8Array;
  mul14: Uint8Array;
}

let aesTablesCache: AesTables | null = null;
function aesTables(): AesTables {
  if (aesTablesCache) return aesTablesCache;
  const mul = (a: number, b: number): number => {
    let r = 0;
    let aa = a;
    let bb = b;
    while (bb) {
      if (bb & 1) r ^= aa;
      aa = ((aa << 1) ^ (aa & 0x80 ? 0x1b : 0)) & 0xff;
      bb >>= 1;
    }
    return r;
  };
  const sbox = new Uint8Array(256);
  const invSbox = new Uint8Array(256);
  const mul9 = new Uint8Array(256);
  const mul11 = new Uint8Array(256);
  const mul13 = new Uint8Array(256);
  const mul14 = new Uint8Array(256);
  for (let i = 0; i < 256; i++) {
    let inv = 0;
    if (i !== 0) {
      for (let j = 1; j < 256; j++) {
        if (mul(i, j) === 1) { inv = j; break; }
      }
    }
    let s = inv;
    for (let r = 1; r <= 4; r++) s ^= ((inv << r) | (inv >> (8 - r))) & 0xff;
    s = (s ^ 0x63) & 0xff;
    sbox[i] = s;
    invSbox[s] = i;
    mul9[i] = mul(i, 9);
    mul11[i] = mul(i, 11);
    mul13[i] = mul(i, 13);
    mul14[i] = mul(i, 14);
  }
  aesTablesCache = { sbox, invSbox, mul9, mul11, mul13, mul14 };
  return aesTablesCache;
}

/** 密钥扩展：返回轮密钥字节串与轮数 Nr。 */
function aesRoundKeys(key: Bytes): { roundKeys: Uint8Array; rounds: number } {
  const nk = key.length / 4;
  if (![4, 6, 8].includes(nk)) {
    throw new Error(`AES 密钥长度应为 16/24/32 字节，实际 ${key.length}`);
  }
  const rounds = nk + 6;
  const { sbox } = aesTables();
  const words: number[][] = [];
  for (let i = 0; i < nk; i++) words.push([...key.subarray(i * 4, i * 4 + 4)]);
  let rcon = 1;
  for (let i = nk; i < 4 * (rounds + 1); i++) {
    let temp = words[i - 1].slice();
    if (i % nk === 0) {
      temp = [sbox[temp[1]] ^ rcon, sbox[temp[2]], sbox[temp[3]], sbox[temp[0]]];
      rcon = ((rcon << 1) ^ (rcon & 0x80 ? 0x1b : 0)) & 0xff;
    } else if (nk > 6 && i % nk === 4) {
      temp = temp.map((b) => sbox[b]);
    }
    words.push(words[i - nk].map((b, j) => b ^ temp[j]));
  }
  const roundKeys = new Uint8Array(words.length * 4);
  words.forEach((w, i) => roundKeys.set(w, i * 4));
  return { roundKeys, rounds };
}

function aesEncryptBlock(
  block: Bytes, roundKeys: Uint8Array, rounds: number, out: Uint8Array, outOff: number,
): void {
  const { sbox } = aesTables();
  const xtime = (a: number) => ((a << 1) ^ (a & 0x80 ? 0x1b : 0)) & 0xff;
  const state = new Uint8Array(16);
  for (let i = 0; i < 16; i++) state[i] = block[i] ^ roundKeys[i];
  for (let round = 1; round <= rounds; round++) {
    // SubBytes + ShiftRows
    const copy = state.slice();
    for (let r = 0; r < 4; r++) {
      for (let c = 0; c < 4; c++) {
        state[c * 4 + r] = sbox[copy[((c + r) % 4) * 4 + r]];
      }
    }
    if (round < rounds) {
      // MixColumns
      for (let c = 0; c < 4; c++) {
        const a0 = state[c * 4];
        const a1 = state[c * 4 + 1];
        const a2 = state[c * 4 + 2];
        const a3 = state[c * 4 + 3];
        state[c * 4] = xtime(a0) ^ (xtime(a1) ^ a1) ^ a2 ^ a3;
        state[c * 4 + 1] = a0 ^ xtime(a1) ^ (xtime(a2) ^ a2) ^ a3;
        state[c * 4 + 2] = a0 ^ a1 ^ xtime(a2) ^ (xtime(a3) ^ a3);
        state[c * 4 + 3] = (xtime(a0) ^ a0) ^ a1 ^ a2 ^ xtime(a3);
      }
    }
    for (let i = 0; i < 16; i++) state[i] ^= roundKeys[round * 16 + i];
  }
  out.set(state, outOff);
}

function aesDecryptBlock(
  block: Bytes, roundKeys: Uint8Array, rounds: number, out: Uint8Array, outOff: number,
): void {
  const { invSbox, mul9, mul11, mul13, mul14 } = aesTables();
  const state = new Uint8Array(16);
  for (let i = 0; i < 16; i++) state[i] = block[i] ^ roundKeys[rounds * 16 + i];
  for (let round = rounds - 1; round >= 0; round--) {
    // InvShiftRows + InvSubBytes
    const copy = state.slice();
    for (let r = 0; r < 4; r++) {
      for (let c = 0; c < 4; c++) {
        state[c * 4 + r] = invSbox[copy[((c - r + 4) % 4) * 4 + r]];
      }
    }
    for (let i = 0; i < 16; i++) state[i] ^= roundKeys[round * 16 + i];
    if (round > 0) {
      // InvMixColumns
      for (let c = 0; c < 4; c++) {
        const a0 = state[c * 4];
        const a1 = state[c * 4 + 1];
        const a2 = state[c * 4 + 2];
        const a3 = state[c * 4 + 3];
        state[c * 4] = mul14[a0] ^ mul11[a1] ^ mul13[a2] ^ mul9[a3];
        state[c * 4 + 1] = mul9[a0] ^ mul14[a1] ^ mul11[a2] ^ mul13[a3];
        state[c * 4 + 2] = mul13[a0] ^ mul9[a1] ^ mul14[a2] ^ mul11[a3];
        state[c * 4 + 3] = mul11[a0] ^ mul13[a1] ^ mul9[a2] ^ mul14[a3];
      }
    }
  }
  out.set(state, outOff);
}

function pkcs7Unpad(data: Bytes): Bytes {
  if (!data.length) return data;
  const pad = data[data.length - 1];
  if (pad < 1 || pad > 16 || pad > data.length) {
    throw new Error("AES 解密填充无效（密钥/IV 可能不对）");
  }
  for (let i = data.length - pad; i < data.length; i++) {
    if (data[i] !== pad) throw new Error("AES 解密填充无效（密钥/IV 可能不对）");
  }
  return data.subarray(0, data.length - pad);
}

function checkBlockAligned(data: Bytes, mode: string): void {
  if (data.length % 16 !== 0) {
    throw new Error(`AES-${mode} 密文长度应为 16 的倍数，实际 ${data.length}`);
  }
}

export function decryptAesEcb(data: Bytes, key: Bytes): Bytes {
  checkBlockAligned(data, "ECB");
  const { roundKeys, rounds } = aesRoundKeys(key);
  const out = new Uint8Array(data.length);
  for (let off = 0; off < data.length; off += 16) {
    aesDecryptBlock(data.subarray(off, off + 16), roundKeys, rounds, out, off);
  }
  return pkcs7Unpad(out);
}

export function decryptAesCbc(data: Bytes, key: Bytes, iv: Bytes): Bytes {
  checkBlockAligned(data, "CBC");
  if (iv.length !== 16) throw new Error(`AES-CBC IV 应为 16 字节，实际 ${iv.length}`);
  const { roundKeys, rounds } = aesRoundKeys(key);
  const out = new Uint8Array(data.length);
  let prev: Bytes = iv;
  for (let off = 0; off < data.length; off += 16) {
    const block = data.subarray(off, off + 16);
    aesDecryptBlock(block, roundKeys, rounds, out, off);
    for (let i = 0; i < 16; i++) out[off + i] ^= prev[i];
    prev = block;
  }
  return pkcs7Unpad(out);
}

/** CFB128：整段段长 16，与 Venera/Dart pointycastle 的 CFB 默认一致。 */
export function decryptAesCfb(data: Bytes, key: Bytes, iv: Bytes): Bytes {
  if (iv.length !== 16) throw new Error(`AES-CFB IV 应为 16 字节，实际 ${iv.length}`);
  const { roundKeys, rounds } = aesRoundKeys(key);
  const out = new Uint8Array(data.length);
  const keystream = new Uint8Array(16);
  let prev: Bytes = iv;
  for (let off = 0; off < data.length; off += 16) {
    aesEncryptBlock(prev, roundKeys, rounds, keystream, 0);
    const n = Math.min(16, data.length - off);
    for (let i = 0; i < n; i++) out[off + i] = data[off + i] ^ keystream[i];
    prev = data.subarray(off, off + 16);
  }
  return out;
}

export function decryptAesOfb(data: Bytes, key: Bytes, iv: Bytes): Bytes {
  if (iv.length !== 16) throw new Error(`AES-OFB IV 应为 16 字节，实际 ${iv.length}`);
  const { roundKeys, rounds } = aesRoundKeys(key);
  const out = new Uint8Array(data.length);
  const keystream = new Uint8Array(16);
  let prev: Bytes = iv;
  for (let off = 0; off < data.length; off += 16) {
    aesEncryptBlock(prev, roundKeys, rounds, keystream, 0);
    const n = Math.min(16, data.length - off);
    for (let i = 0; i < n; i++) out[off + i] = data[off + i] ^ keystream[i];
    prev = keystream.slice();
  }
  return out;
}
