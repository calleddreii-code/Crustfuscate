(function (root, factory) {
  const api = factory(typeof module !== "undefined" && module.exports ? {  } : {  });
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else {
    root.CrustfuscateFeatures = root.CrustfuscateFeatures || {};
    root.CrustfuscateFeatures.macros = api;
  }
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  // SECTION 4: MACRO REGISTRY
  //=====================================================================
  const RESERVED_PREFIX = "CFS";
  const MACRO_FUNCS = new Set([
    "CFS_ENCSTR","CFS_STRENC","CFS_ENCBUF","CFS_BUFENC","CFS_ENCNUM",
    "CFS_ENCFUNC","CFS_FUNCENC","CFS_CRASH","CFS_STACKALLOC",
    "CFS_PRECHECK","CFS_REWRITE"
  ]);
  const MACRO_VALUES = new Set(["CFS_OBFUSCATED"]);
  const MACRO_ATTRS = new Set(["CFS_NO_VIRTUALIZE"]);
  const ALL_KNOWN = new Set([...MACRO_FUNCS, ...MACRO_VALUES, ...MACRO_ATTRS]);

  function isConstantExpr(e) {
    if (!e) return false;
    const k = e.kind;
    if (k === "Number" || k === "String" || k === "True" || k === "False" || k === "Nil") return true;
    if (k === "Paren") return isConstantExpr(e.e);
    if (k === "UnOp" && (e.op === "-" || e.op === "~")) return isConstantExpr(e.e);
    if (k === "BinOp") return isConstantExpr(e.l) && isConstantExpr(e.r);
    if (k === "Table") {
      for (const f of e.fields) {
        if (f.ftype === "expr" && !isConstantExpr(f.k)) return false;
        if (!isConstantExpr(f.v)) return false;
      }
      return true;
    }
    return false;
  }

  function evalConst(e) {
    const k = e.kind;
    if (k === "Number" || k === "String") return e.v;
    if (k === "True") return true;
    if (k === "False") return false;
    if (k === "Nil") return null;
    if (k === "Paren") return evalConst(e.e);
    if (k === "UnOp") {
      const v = evalConst(e.e);
      if (e.op === "-") return -v;
      return -v - 1;
    }
    if (k === "BinOp") {
      const l = evalConst(e.l), r = evalConst(e.r);
      switch (e.op) {
        case "+": return l + r; case "-": return l - r;
        case "*": return l * r; case "/": return l / r;
        case "%": return l % r; case "^": return Math.pow(l, r);
        case "..": return String(l) + String(r);
        case "==": return l === r; case "~=": return l !== r;
        case "<": return l < r; case "<=": return l <= r;
        case ">": return l > r; case ">=": return l >= r;
        case "and": return l && r; case "or": return l || r;
      }
    }
    if (k === "Table") return {};
    throw new Error("not a constant expression");
  }

  function isHex64(s) {
    if (typeof s !== "string") return false;
    if (s.length === 66 && s.charAt(0) === "{" && s.charAt(s.length - 1) === "}") {
      s = s.substring(1, s.length - 1);
    }
    return s.length === 64 && /^[0-9a-fA-F]+$/.test(s);
  }

  const MAX_AST_DEPTH = 5000;

  function checkReserved(ast) {
    let depth = 0;
    function walk(n) {
      if (!n || typeof n !== "object") return;
      if (++depth > MAX_AST_DEPTH) { depth--; throw new Error("AST too deeply nested"); }
      try {
        if (n.kind === "Name") {
          const x = n.name;
          if (x.startsWith(RESERVED_PREFIX) && !ALL_KNOWN.has(x)) {
            throw new Error(`reserved identifier ${JSON.stringify(x)}`);
          }
        }
        if (n.kind === "CallExpr" && n.fn && n.fn.kind === "Name") {
          const f = n.fn.name;
          if (MACRO_VALUES.has(f)) throw new Error(f + " is a value, not a function");
          if (f.startsWith(RESERVED_PREFIX) && !MACRO_FUNCS.has(f)) {
            throw new Error("unknown CFS macro " + JSON.stringify(f));
          }
        }
        for (const key in n) {
          if (key === "kind") continue;
          const v = n[key];
          if (Array.isArray(v)) {
            for (const x of v) {
              if (x && typeof x === "object") {
                if (x.kind) walk(x);
                else {
                  if (x.cond) walk(x.cond);
                  if (x.body) for (const b of x.body) walk(b);
                  if (x.k) walk(x.k);
                  if (x.v) walk(x.v);
                }
              }
            }
          } else if (v && typeof v === "object" && v.kind) walk(v);
        }
      } finally { depth--; }
    }
    walk(ast);
  }

  //=====================================================================
  // 
  return { RESERVED_PREFIX, MACRO_FUNCS, MACRO_VALUES, MACRO_ATTRS, ALL_KNOWN, isConstantExpr, evalConst, isHex64, MAX_AST_DEPTH, checkReserved };
});