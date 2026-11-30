(function (root, factory) {
  const api = factory(typeof module !== "undefined" && module.exports ? {  } : {  });
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else {
    root.CrustfuscateFeatures = root.CrustfuscateFeatures || {};
    root.CrustfuscateFeatures.junk = api;
  }
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  // SECTION 5: JUNK
  //=====================================================================
  function randIdent(rng) {
    const L = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
    const len = rng.int(6, 12);
    let name = "";
    for (let i = 0; i < len; i++) name += L.charAt(rng.int(0, L.length - 1));
    return "__" + name;
  }

  function genJunk(rng, depth) {
    const choice = rng.int(1, 13);
    if (choice === 1) return { kind: "Local", names: [randIdent(rng)], exprs: [{ kind: "Number", v: rng.int(1, 9999) }] };
    if (choice === 2) return { kind: "Local", names: [randIdent(rng)], exprs: [{ kind: "String", v: randIdent(rng) }] };
    if (choice === 3 && depth < 2) {
      const inner = [];
      const n = rng.int(1, 3);
      for (let i = 0; i < n; i++) inner.push(genJunk(rng, depth + 1));
      return { kind: "If", clauses: [{ cond: { kind: "False" }, body: inner }], orelse: null };
    }
    if (choice === 4 && depth < 2) {
      const inner = [];
      const n = rng.int(1, 2);
      for (let i = 0; i < n; i++) inner.push(genJunk(rng, depth + 1));
      return { kind: "While", cond: { kind: "False" }, body: inner };
    }
    if (choice === 5 && depth < 2) {
      const inner = [];
      const n = rng.int(1, 2);
      for (let i = 0; i < n; i++) inner.push(genJunk(rng, depth + 1));
      return { kind: "Repeat", cond: { kind: "True" }, body: inner };
    }
    if (choice === 6 && depth < 2) {
      return {
        kind: "NumFor",
        var: randIdent(rng).replace(/^__/, ""),
        from: { kind: "Number", v: 1 },
        to: { kind: "Number", v: 0 },
        step: { kind: "Number", v: 1 },
        body: [],
      };
    }
    if (choice === 7) {
      const n = randIdent(rng);
      return { kind: "Do", body: [
        { kind: "Local", names: [n], exprs: [{ kind: "Table", fields: [] }] },
        { kind: "Assign",
          targets: [{ kind: "Index", obj: { kind: "Name", name: n }, key: { kind: "String", v: "k" } }],
          exprs: [{ kind: "Number", v: rng.int(1, 99) }] },
      ]};
    }
    if (choice === 8) {
      const n = randIdent(rng);
      return { kind: "Do", body: [
        { kind: "Local", names: [n], exprs: [{ kind: "Number", v: rng.int(1, 999) }] },
        { kind: "If", clauses: [{
          cond: { kind: "False" },
          body: [{ kind: "Assign", targets: [{ kind: "Name", name: n }],
            exprs: [{ kind: "BinOp", op: "*", l: { kind: "Name", name: n }, r: { kind: "Number", v: 2 } }] }],
        }], orelse: null },
      ]};
    }
    if (choice === 9 && depth < 2) {
      const n = randIdent(rng).replace(/^__/, "");
      return { kind: "GenFor", names: [n], exprs: [
        { kind: "Name", name: "pairs" },
        { kind: "Table", fields: [] },
      ], body: [] };
    }
    if (choice === 10) {
      const n = randIdent(rng);
      return { kind: "Do", body: [
        { kind: "Local", names: [n], exprs: [{ kind: "Number", v: rng.int(-999, 999) }] },
        { kind: "Assign", targets: [{ kind: "Name", name: n }],
          exprs: [{ kind: "BinOp", op: "%", l: { kind: "Name", name: n }, r: { kind: "Number", v: rng.int(2, 97) } }] },
        { kind: "ExprStat", expr: { kind: "Name", name: n } },
      ]};
    }
    if (choice === 11) {
      return { kind: "If", clauses: [{
        cond: { kind: "False" },
        body: [{ kind: "Local", names: [randIdent(rng)], exprs: [{ kind: "String", v: randIdent(rng) }] }],
      }], orelse: null };
    }
    if (choice === 12 && depth < 2) {
      const inner = [];
      const n = rng.int(2, 4);
      for (let i = 0; i < n; i++) inner.push(genJunk(rng, depth + 1));
      return { kind: "Do", body: [{ kind: "If", clauses: [{
        cond: { kind: "False" }, body: inner,
      }], orelse: null }] };
    }
    const n = randIdent(rng);
    return { kind: "Do", body: [
      { kind: "Local", names: [n], exprs: [{ kind: "Number", v: 0 }] },
      { kind: "Assign", targets: [{ kind: "Name", name: n }],
        exprs: [{ kind: "BinOp", op: "+", l: { kind: "Name", name: n }, r: { kind: "Number", v: rng.int(1, 99) } }] }
    ]};
  }

  function injectJunk(ast, rng, density) {
    if (density <= 0) return ast;
    function transformList(list) {
      if (!Array.isArray(list) || list.length === 0) return;
      if (!list[0] || !list[0].kind) return;
      for (const s of list) transformNode(s);
      const out = [];
      for (const s of list) {
        if (rng.int(1, 10) <= density) out.push(genJunk(rng, 0));
        out.push(s);
      }
      list.length = 0;
      for (const s of out) list.push(s);
    }
    function transformNode(n) {
      if (!n || typeof n !== "object" || !n.kind) return;
      const k = n.kind;
      if (k === "If") {
        for (const c of n.clauses) { transformNode(c.cond); transformList(c.body); }
        if (n.orelse) transformList(n.orelse);
      } else if (k === "While" || k === "Repeat" || k === "NumFor" || k === "GenFor") {
        if (n.cond) transformNode(n.cond);
        if (n.from) transformNode(n.from);
        if (n.to) transformNode(n.to);
        if (n.step) transformNode(n.step);
        if (n.exprs) for (const e of n.exprs) transformNode(e);
        transformList(n.body);
      } else if (k === "Do" || k === "Function") {
        transformList(n.body);
      } else if (k === "LocalFunction" || k === "FunctionDecl") {
        if (n.func && n.func.body) transformList(n.func.body);
      } else if (k === "Local" || k === "Assign" || k === "Return") {
        if (n.exprs) for (const e of n.exprs) transformNode(e);
        if (n.targets) for (const t of n.targets) transformNode(t);
      } else if (k === "ExprStat") {
        transformNode(n.expr);
      } else if (k === "BinOp" || k === "UnOp" || k === "Paren") {
        if (n.l) transformNode(n.l); if (n.r) transformNode(n.r); if (n.e) transformNode(n.e);
      } else if (k === "Cast") {
        transformNode(n.expr);
      } else if (k === "InterpolatedString") {
        for (const part of n.parts) transformNode(part);
      } else if (k === "IfExpr") {
        for (const c of n.clauses) { transformNode(c.cond); transformNode(c.value); }
        transformNode(n.elseValue);
      } else if (k === "Index") {
        transformNode(n.obj); transformNode(n.key);
      } else if (k === "CallExpr") {
        transformNode(n.fn); for (const a of n.args) transformNode(a);
      } else if (k === "MethodCall") {
        transformNode(n.obj); for (const a of n.args) transformNode(a);
      } else if (k === "Table") {
        for (const f of n.fields) { if (f.k) transformNode(f.k); transformNode(f.v); }
      }
    }
    if (ast.kind === "Chunk") transformList(ast.body);
    else transformNode(ast);
    return ast;
  }

  //=====================================================================
  // 
  return { randIdent, injectJunk };
});