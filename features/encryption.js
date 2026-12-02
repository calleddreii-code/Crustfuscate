(function (root, factory) {
  const api = factory(typeof module !== "undefined" && module.exports ? { compiler: require('./compiler.js') } : { compiler: root.CrustfuscateFeatures.compiler });
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else {
    root.CrustfuscateFeatures = root.CrustfuscateFeatures || {};
    root.CrustfuscateFeatures.encryption = api;
  }
})(typeof self !== "undefined" ? self : this, function (deps) {
  "use strict";
  const { xorByte } = deps.compiler;
  // SECTION 10: ENCRYPTION
  //=====================================================================
  function makeSbox(rng) {
    const s = [];
    for (let i = 0; i < 256; i++) s.push(i);
    return rng.shuffle(s);
  }
  function applySbox(sbox, data) {
    const out = [];
    for (let i = 0; i < data.length; i++) out.push(String.fromCharCode(sbox[data.charCodeAt(i)]));
    return out.join("");
  }
  function applyRot(data, rot) {
    const out = [];
    for (let i = 0; i < data.length; i++) {
      const b = data.charCodeAt(i);
      const r = ((b * Math.pow(2, rot)) % 256 + Math.floor(b / Math.pow(2, 8 - rot))) % 256;
      out.push(String.fromCharCode(r));
    }
    return out.join("");
  }
  function checksum(data) {
    let s = 0;
    for (let i = 0; i < data.length; i++) s = (s * 31 + data.charCodeAt(i)) % 4294967291;
    return s;
  }
  function checksumAdler32(data) {
    let a = 1;
    let b = 0;
    for (let i = 0; i < data.length; i++) {
      a = (a + data.charCodeAt(i)) % 65521;
      b = (b + a) % 65521;
    }
    return b * 65536 + a;
  }
  function xorBytesWithKey(data, key) {
    const out = [];
    const klen = key.length;
    for (let i = 0; i < data.length; i++) {
      out.push(String.fromCharCode(xorByte(data.charCodeAt(i), key.charCodeAt(i % klen))));
    }
    return out.join("");
  }
  function encryptBlob(plain, rng) {
    const keyBytes = [];
    for (let i = 0; i < 16; i++) keyBytes.push(rng.byte());
    const key = String.fromCharCode.apply(null, keyBytes);
    const sbox = makeSbox(rng);
    let data = xorBytesWithKey(plain, key);
    data = applySbox(sbox, data);
    data = applyRot(data, 3);
    const out = [];
    for (let i = 0; i < data.length; i++) out.push(String.fromCharCode(xorByte(data.charCodeAt(i), i % 256)));
    data = out.join("");
    const sum = checksum(plain);
    const adler = checksumAdler32(plain);
    return { data, key, sbox, sum, adler };
  }

  //=====================================================================
  // 
  return { makeSbox, applySbox, applyRot, checksum, checksumAdler32, xorBytesWithKey, encryptBlob };
});