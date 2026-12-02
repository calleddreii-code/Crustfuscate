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
  const OPCODE_TOKEN_ALPHABET = "!#$%&()*+,-./:;?";

  function encodeOpcodeToken(value) {
    const byte = value & 0xFF;
    return OPCODE_TOKEN_ALPHABET.charAt(byte >>> 4) + OPCODE_TOKEN_ALPHABET.charAt(byte & 0x0F);
  }

  function decodeOpcodeToken(token) {
    if (typeof token !== "string" || token.length !== 2) {
      throw new Error("invalid opcode token");
    }
    const high = OPCODE_TOKEN_ALPHABET.indexOf(token.charAt(0));
    const low = OPCODE_TOKEN_ALPHABET.indexOf(token.charAt(1));
    if (high < 0 || low < 0) throw new Error("invalid opcode token");
    return high * 16 + low;
  }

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

  function createOpcodeScramble(rng) {
    const oddMultipliers = [1, 3, 5, 7, 9, 11, 13, 15, 17, 19, 21, 23, 25, 27, 29, 31,
      33, 35, 37, 39, 41, 43, 45, 47, 49, 51, 53, 55, 57, 59, 61, 63,
      65, 67, 69, 71, 73, 75, 77, 79, 81, 83, 85, 87, 89, 91, 93, 95,
      97, 99, 101, 103, 105, 107, 109, 111, 113, 115, 117, 119, 121, 123, 125, 127,
      129, 131, 133, 135, 137, 139, 141, 143, 145, 147, 149, 151, 153, 155, 157, 159,
      161, 163, 165, 167, 169, 171, 173, 175, 177, 179, 181, 183, 185, 187, 189, 191,
      193, 195, 197, 199, 201, 203, 205, 207, 209, 211, 213, 215, 217, 219, 221, 223,
      225, 227, 229, 231, 233, 235, 237, 239, 241, 243, 245, 247, 249, 251, 253, 255];
    return {
      mul: oddMultipliers[rng.int(0, oddMultipliers.length - 1)],
      add: rng.byte(),
      xor: rng.byte(),
    };
  }

  function mangleOpcodeId(id, scramble) {
    if (!scramble) return id & 0xFF;
    return ((((id ^ scramble.xor) & 0xFF) * scramble.mul + scramble.add) & 0xFF);
  }

  function scrambleOpcodeMap(opcodeMap, rng) {
    const scramble = rng && typeof rng.int === "function" ? createOpcodeScramble(rng) : null;
    if (!scramble) return { map: opcodeMap, scramble: null };
    const map = {};
    for (const name in opcodeMap) map[name] = mangleOpcodeId(opcodeMap[name], scramble);
    return { map, scramble };
  }

  function encryptInstruction(ins, opcodeMap, keys, opcodeScramble) {
    const op = mangleOpcodeId(opcodeMap[ins.op], opcodeScramble);
    const eop = xorByte(op, keys.k0);
    const fields = [encodeOpcodeToken(eop)];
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

  function serializeFunc(f, opcodeMap, keys, typeMap, opcodeScramble) {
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
    for (const ins of f.code) code.push(encryptInstruction(ins, opcodeMap, keys, opcodeScramble));
    parts.push("C" + code.join("\x02"));
    return parts.join("\x03");
  }

  //=====================================================================
  // 
  return {
    OPCODE_TOKEN_ALPHABET,
    encodeOpcodeToken,
    decodeOpcodeToken,
    encodeUtf8Hex,
    serializeConst,
    createOpcodeScramble,
    mangleOpcodeId,
    scrambleOpcodeMap,
    encryptInstruction,
    serializeFunc,
  };
});