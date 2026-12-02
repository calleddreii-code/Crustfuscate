(function (root, factory) {
  const api = factory(typeof module !== "undefined" && module.exports ? { rng: require('./rng.js'), lexer: require('./lexer.js'), parser: require('./parser.js'), ast: require('./ast.js'), macros: require('./macros.js'), junk: require('./junk.js'), flatten: require('./flatten.js'), compiler: require('./compiler.js'), registers: require('./registers.js'), serialization: require('./serialization.js'), encryption: require('./encryption.js'), loader: require('./loader.js') } : { rng: root.CrustfuscateFeatures.rng, lexer: root.CrustfuscateFeatures.lexer, parser: root.CrustfuscateFeatures.parser, ast: root.CrustfuscateFeatures.ast, macros: root.CrustfuscateFeatures.macros, junk: root.CrustfuscateFeatures.junk, flatten: root.CrustfuscateFeatures.flatten, compiler: root.CrustfuscateFeatures.compiler, registers: root.CrustfuscateFeatures.registers, serialization: root.CrustfuscateFeatures.serialization, encryption: root.CrustfuscateFeatures.encryption, loader: root.CrustfuscateFeatures.loader });
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else {
    root.CrustfuscateFeatures = root.CrustfuscateFeatures || {};
    root.CrustfuscateFeatures.builder = api;
  }
})(typeof self !== "undefined" ? self : this, function (deps) {
  "use strict";
  const { makeRng } = deps.rng; const { Lexer } = deps.lexer; const { Parser } = deps.parser; const { validate } = deps.ast; const { checkReserved } = deps.macros; const { injectJunk } = deps.junk; const { applyFlatten } = deps.flatten; const { ISA, Compiler } = deps.compiler;   const { permuteRegisters } = deps.registers; const { serializeFunc, createOpcodeScramble } = deps.serialization; const { encryptBlob } = deps.encryption; const { genLoader } = deps.loader;
  const { minifyLua } = typeof module !== "undefined" && module.exports
    ? require("./minifier.js")
    : globalThis.CrustfuscateFeatures.minifier;

  function parse(source) {
    if (typeof source !== "string") throw new TypeError("source must be a string");
    return validate(new Parser(new Lexer(source).tokenize()).parseChunk());
  }

  // SECTION 12: BUILDER
  //=====================================================================
  function build(source, opts) {
    opts = opts || {};
    const profiles = {
      compact: { density: 0, flatten: false },
      balanced: { density: 4, flatten: false },
      max: { density: 12, flatten: true },
    };
    const profileName = opts.profile || "max";
    const profile = Object.prototype.hasOwnProperty.call(profiles, profileName)
      ? profiles[profileName]
      : null;
    if (!profile) {
      throw new Error("unsupported profile: " + profileName + " (expected compact, balanced, or max)");
    }
    const target = opts.target || "lua51";
    const seed = opts.seed;
    if (!["lua51", "lua54", "luau"].includes(target)) {
      throw new Error("unsupported target: " + target + " (expected lua51, lua54, or luau)");
    }

    if (typeof source === "string" &&
        (source.indexOf("-- obfuscated with crustfuscate") !== -1 ||
         source.indexOf("-- Crustfuscate ") !== -1 ||
         source.indexOf("-- [[ Obfuscated using Crustfuscate ") !== -1) &&
        source.indexOf("local __cf") !== -1) {
      throw new Error("input already looks obfuscated");
    }

    const rng = makeRng(seed);
    const ast = parse(source);
    checkReserved(ast);

    if (profile.density > 0) injectJunk(ast, rng, profile.density);
    if (profile.flatten) applyFlatten(ast, rng);

    const compiler = new Compiler(rng);
    const mainFi = compiler.compileFunction(ast);

    for (const f of compiler.functions) {
      if (f.gotos && f.labels) {
        for (const g of f.gotos) {
          const target_pc = f.labels[g.label];
          if (target_pc) f.code[g.pc - 1].args[0] = target_pc - g.pc;
        }
      }
    }

    const opcodeMap = {};
    const used = new Set();
    for (const name of ISA) {
      let idx;
      do { idx = rng.int(10, 250); } while (used.has(idx));
      used.add(idx);
      opcodeMap[name] = idx;
    }
    const opcodeScramble = opts.scrambleOpcodes === false ? null : createOpcodeScramble(rng);

    const keys = {
      k0: rng.byte(), k1: rng.byte(), k2: rng.byte(), k3: rng.byte(), k4: rng.byte(),
    };
    const typeAlphabet = "ACDEFGHJKLMNPQRSTUVWXYZacdefghijklmnpqrstuvwxyz0123456789";
    const typeTags = typeAlphabet.split("");
    rng.shuffle(typeTags);
    const typeMap = {
      integer: typeTags[0],
      double: typeTags[1],
      string: typeTags[2],
      boolean: typeTags[3],
      nil: typeTags[4],
      unknown: typeTags[5],
    };

    // FIX #4: permute registers AFTER compile, BEFORE serialize
    for (const f of compiler.functions) permuteRegisters(f, rng);

    const fnParts = [];
    for (const f of compiler.functions) fnParts.push(serializeFunc(f, opcodeMap, keys, typeMap, opcodeScramble));
    const plain = fnParts.join("\x04");
    const { data: blob, key, sbox, sum, adler } = encryptBlob(plain, rng);
    return minifyLua(genLoader(rng, blob, key, sbox, opcodeMap, keys, mainFi, sum, adler, typeMap, opcodeScramble));
  }
  return { build, parse };
});