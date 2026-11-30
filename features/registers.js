(function (root, factory) {
  const api = factory(typeof module !== "undefined" && module.exports ? { compiler: require('./compiler.js') } : { compiler: root.CrustfuscateFeatures.compiler });
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else {
    root.CrustfuscateFeatures = root.CrustfuscateFeatures || {};
    root.CrustfuscateFeatures.registers = api;
  }
})(typeof self !== "undefined" ? self : this, function (deps) {
  "use strict";
  const { REG_ARGS } = deps.compiler;
  // SECTION 8: REGISTER PERMUTATION — FIX #4: also remap stackalloc keys
  //=====================================================================
  function permuteRegisters(f, rng) {
    if (f.regs === 0) return;

    // CALL, RETURN and VARARG address register windows by arithmetic
    // (base + offset). Those windows must remain contiguous after
    // permutation, so keep every register participating in such a window
    // fixed and shuffle only the remaining temporary registers.
    const pinned = new Set();
    function pinWindow(base, count) {
      if (!Number.isInteger(base) || !Number.isInteger(count) || count <= 0) return;
      for (let i = 0; i < count; i++) {
        const register = base + i;
        if (register >= 0 && register < f.regs) pinned.add(register);
      }
    }
    for (const ins of f.code) {
      const a = ins.args || [];
      if (ins.op === "CALL") {
        const nargs = a[1] || 0;
        const argWindow = nargs < 0 ? -nargs : nargs;
        const resultWindow = a[2] < 0 ? 1 : Math.max(0, (a[2] || 0) - 1);
        pinWindow(a[0], 1 + Math.max(argWindow, resultWindow));
      } else if (ins.op === "RETURN") {
        pinWindow(a[0], a[1] < 0 ? -a[1] : (a[1] || 0));
      } else if (ins.op === "VARARG") {
        pinWindow(a[0], a[1] < 0 ? 1 : (a[1] || 0));
      }
    }

    const perm = Array.from({ length: f.regs }, (_, index) => index);
    const movable = perm.filter(index => !pinned.has(index));
    const shuffled = movable.slice();
    rng.shuffle(shuffled);
    for (let i = 0; i < movable.length; i++) perm[movable[i]] = shuffled[i];

    for (const ins of f.code) {
      const mask = REG_ARGS[ins.op];
      if (!mask) continue;
      for (let i = 0; i < mask.length && i < ins.args.length; i++) {
        if (mask[i] && typeof ins.args[i] === "number") {
          const v = ins.args[i];
          if (v >= 0 && v < f.regs) ins.args[i] = perm[v];
        }
      }
    }

    // Captured parent registers are metadata on child functions. Remap each
    // descriptor once, after the parent instruction stream has been mapped.
    for (const child of f.children || []) {
      for (const upvalue of child.upvalues) {
        if (upvalue.instack) upvalue.index = perm[upvalue.index];
      }
    }
    if (f.stackalloc) {
      const ns = {};
      for (const oldId in f.stackalloc) {
        ns[perm[parseInt(oldId, 10)]] = f.stackalloc[oldId];
      }
      f.stackalloc = ns;
    }
  }

  //=====================================================================
  // 
  return { REG_ARGS, permuteRegisters };
});