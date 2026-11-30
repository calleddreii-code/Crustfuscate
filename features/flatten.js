(function (root, factory) {
  const api = factory(typeof module !== "undefined" && module.exports ? { junk: require('./junk.js') } : { junk: root.CrustfuscateFeatures.junk });
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else {
    root.CrustfuscateFeatures = root.CrustfuscateFeatures || {};
    root.CrustfuscateFeatures.flatten = api;
  }
})(typeof self !== "undefined" ? self : this, function (deps) {
  "use strict";
  const { randIdent } = deps.junk;
  // SECTION 6: FLATTEN
  //=====================================================================
  function containsControl(stmts) {
    for (const s of stmts) {
      const k = s.kind;
      if (k === "Break" || k === "Continue" || k === "Return" || k === "Goto" || k === "Label") return true;
      if (k === "While" || k === "Repeat" || k === "NumFor" || k === "GenFor" || k === "Do") {
        if (containsControl(s.body)) return true;
      }
      if (k === "If") {
        for (const c of s.clauses) if (containsControl(c.body)) return true;
        if (s.orelse && containsControl(s.orelse)) return true;
      }
    }
    return false;
  }

  function flattenBody(rng, stmts) {
    const out = [];
    let run = [];
    function flushRun() {
      if (run.length === 0) return;
      if (run.length < 2) { for (const s of run) out.push(s); run = []; return; }
      const stateVar = randIdent(rng);
      const states = [];
      const usedStates = new Set();
      while (states.length < run.length) {
        const state = rng.int(100000, 2147483646);
        if (!usedStates.has(state)) {
          usedStates.add(state);
          states.push(state);
        }
      }
      out.push({ kind: "Local", names: [stateVar], exprs: [{ kind: "Number", v: states[0] }] });
      const cases = [];
      for (let i = 0; i < run.length; i++) {
        const body = [run[i]];
        if (i < run.length - 1) {
          body.push({ kind: "Assign", targets: [{ kind: "Name", name: stateVar }],
            exprs: [{ kind: "Number", v: states[i + 1] }] });
        } else {
          body.push({ kind: "Break" });
        }
        cases.push({ kind: "If",
          clauses: [{ cond: { kind: "BinOp", op: "==",
            l: { kind: "Name", name: stateVar },
            r: { kind: "Number", v: states[i] } }, body }],
          orelse: null });
      }
      rng.shuffle(cases);
      const whileBody = cases;
      out.push({ kind: "While", cond: { kind: "True" }, body: whileBody });
      run = [];
    }
    for (const s of stmts) {
      const k = s.kind;
      if (k === "Local" || k === "LocalFunction" || k === "FunctionDecl" ||
          k === "Break" || k === "Continue" || k === "Return" || k === "Goto" || k === "Label") {
        flushRun();
        out.push(s);
      } else {
        run.push(s);
      }
    }
    flushRun();
    return out;
  }

  function applyFlatten(ast, rng) {
    function transformList(list) {
      if (!Array.isArray(list) || list.length === 0) return;
      if (!list[0] || !list[0].kind) return;
      for (const s of list) transformNode(s);
      if (!containsControl(list)) {
        const newList = flattenBody(rng, list);
        list.length = 0;
        for (const s of newList) list.push(s);
      }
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
  return { applyFlatten };
});