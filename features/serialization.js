(function (root, factory) {
  const api = factory(typeof module !== "undefined" && module.exports ? { compiler: require('./compiler.js') } : { compiler: root.CrustfuscateFeatures.compiler });
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else {
    root.CrustfuscateFeatures = root.CrustfuscateFeatures || {};
    root.CrustfuscateFeatures.serialization = api;
  }
})(typeof self !== "undefined" ? self : this, function (deps) {
  "use strict";
  const { xorByte } = deps.compiler;
  // SECTION 9: SERIALIZATION + PER-INSTRUCTION ENCRYPTION
  //=====================================================================
  function encodeUtf8Hex(value) {
    let hex = "";
    for (const character of String(value)) {
      let cp = character.codePointAt(0);
      if (cp >= 0xD800 && cp <= 0xDFFF) cp = 0xFFFD;
      const bytes = cp <= 0x7F ? [cp]
        : cp <= 0x7FF ? [0xC0 | (cp >> 6), 0x80 | (cp & 0x3F)]
        : cp <= 0xFFFF ? [0xE0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3F), 0x80 | (cp & 0x3F)]
        : [0xF0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3F), 0x80 | ((cp >> 6) & 0x3F), 0x80 | (cp & 0x3F)];
      for (const byte of bytes) hex += byte.toString(16).padStart(2, "0");
    }
    return hex;
  }

  function serializeConst(c, typeMap) {
    typeMap = typeMap || {};
    const tag = name => typeMap[name] || ({ integer: "N", double: "D", string: "S", boolean: "B", nil: "Z", unknown: "?" })[name];
    if (c.type === "number") {
      if (Math.floor(c.v) === c.v && Math.abs(c.v) < 2147483648) return tag("integer") + c.v;
      return tag("double") + c.v;
    }
    // Hex encoding keeps control separators out of the serialized constant
    // stream and preserves the source string's UTF-8 byte representation.
    if (c.type === "string") return tag("string") + encodeUtf8Hex(c.v);
    if (c.type === "boolean") return tag("boolean") + (c.v ? "1" : "0");
    if (c.v == null) return tag("nil");
    return tag("unknown") + String(c.v);
  }

  function encryptInstruction(ins, opcodeMap, keys) {
    const op = opcodeMap[ins.op];
    const eop = xorByte(op, keys.k0);
    const fields = [String(eop)];
    for (let i = 0; i < 4; i++) {
      const raw = (i < ins.args.length && typeof ins.args[i] === "number") ? (ins.args[i] | 0) : 0;
      const k = keys["k" + (i + 1)];
      const b0 = xorByte(raw & 0xFF, k);
      const b1 = xorByte((raw >> 8) & 0xFF, k);
      const b2 = xorByte((raw >> 16) & 0xFF, k);
      const b3 = xorByte((raw >> 24) & 0xFF, k);
      const enc = ((b0 & 0xFF) | ((b1 & 0xFF) << 8) | ((b2 & 0xFF) << 16) | ((b3 & 0xFF) << 24)) >>> 0;
      fields.push(String(enc));
    }
    return fields.join("\x01");
  }

  function serializeFunc(f, opcodeMap, keys, typeMap) {
    const parts = [];
    const upvalues = (f.upvalues || [])
      .map(upvalue => (upvalue.instack ? "i" : "u") + upvalue.index)
      .join(",");
    parts.push("P" + f.params.length + ";V" + (f.isVararg ? 1 : 0) +
      ";R" + f.regs + ";N" + (f.isNative ? 1 : 0) + ";U" + upvalues);
    const consts = [];
    for (const c of f.consts) consts.push(serializeConst(c, typeMap));
    parts.push("K" + consts.join("\x01"));
    const code = [];
    for (const ins of f.code) code.push(encryptInstruction(ins, opcodeMap, keys));
    parts.push("C" + code.join("\x02"));
    return parts.join("\x03");
  }

  //=====================================================================
  // 
  return { encodeUtf8Hex, serializeConst, encryptInstruction, serializeFunc };
});