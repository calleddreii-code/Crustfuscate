(function (root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else {
    root.CrustfuscateFeatures = root.CrustfuscateFeatures || {};
    root.CrustfuscateFeatures.ast = api;
  }
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  // ---------------------------------------------------------------------------
  // Schema: single source of truth for kinds, fields, and child arity.
  //   "node"   -> required single node
  //   "node?"  -> optional single node
  //   "node[]" -> array of nodes
  //   "node[]?" -> optional array of nodes
  //   "any"    -> traversed opportunistically, not structurally required
  //
  // Fields listed with multiple aliases (e.g. "value|raw|text") accept any one.
  // ---------------------------------------------------------------------------
  const SCHEMA = {
    Chunk:              { body: "node[]" },
    Do:                 { body: "node[]" },
    Local:              { names: "any", values: "node[]", attribs: "any" },
    LocalFunction:      { name: "any", func: "node" },
    Assign:             { targets: "node[]", values: "node[]" },
    If:                 { clauses: "node[]", elseBody: "node[]?" },
    IfClause:           { cond: "node", body: "node[]" },
    While:              { cond: "node", body: "node[]" },
    Repeat:             { body: "node[]", cond: "node" },
    NumFor:             { varName: "any", start: "node", stop: "node", step: "node?", body: "node[]" },
    GenFor:             { names: "any", exprs: "node[]", body: "node[]" },
    FunctionDecl:       { name: "any", func: "node", isMethod: "any" },
    Function:           { params: "any", vararg: "any", body: "node[]", isMethod: "any" },
    Break:              {},
    Continue:           {},
    Goto:               { label: "any" },
    Label:              { name: "any" },
    Return:             { values: "node[]" },
    ExprStat:           { expr: "node" },
    TypeAlias:          { name: "any", type: "any" },
    Number:             { value: "any", raw: "any" },
    String:             { value: "any", raw: "any", text: "any" },
    InterpolatedString: { parts: "node[]" },
    Nil:                {},
    True:               {},
    False:              {},
    Name:               { name: "any" },
    Paren:              { expr: "node" },
    Vararg:             {},
    UnOp:               { op: "any", operand: "node" },
    BinOp:              { op: "any", left: "node", right: "node" },
    Cast:               { expr: "node", type: "any" },
    IfExpr:             { clauses: "node[]", elseExpr: "node" },
    IfExprClause:       { cond: "node", value: "node" },
    Index:              { object: "node", key: "node", isDot: "any" },
    Table:              { fields: "node[]" },
    TableField:         { k: "any", v: "node" },
    CallExpr:           { callee: "node", args: "node[]" },
    MethodCall:         { object: "node", method: "any", args: "node[]" },
  };

  // Field aliases: maps a logical field to the set of keys that may provide it.
  // Lets us accept your parser's real names without renaming anything.
  const ALIASES = {
    Local:     { values: ["values", "exprs"], attribs: ["attribs", "attributes"] },
    Assign:    { values: ["values", "exprs"] },
    If:        { elseBody: ["elseBody", "orelse"] },
    Function:  { vararg: ["vararg", "isVararg"] },
    Return:    { values: ["values", "exprs"] },
    IfExpr:    { elseExpr: ["elseExpr", "elseValue"] },
    Number:    { value: ["value", "raw", "text", "v"] },
    String:    { value: ["value", "raw", "text", "v"] },
    Paren:     { expr: ["expr", "e"] },
    UnOp:      { operand: ["operand", "e"] },
    BinOp:     { left: ["left", "l"], right: ["right", "r"] },
    Index:     { object: ["object", "obj"] },
    MethodCall:{ object: ["object", "obj"], method: ["method", "name"] },
    CallExpr: { callee: ["callee", "base", "func", "fn"] },
    NumFor:   { start: ["start", "from"], stop: ["stop", "to"], varName: ["varName", "name", "var"] },
  };

  const NODE_KINDS = new Set(Object.keys(SCHEMA));

  // ---------------------------------------------------------------------------
  // Predicates
  // ---------------------------------------------------------------------------
  function isNode(value) {
    return !!value && typeof value === "object" && !Array.isArray(value)
      && typeof value.kind === "string" && NODE_KINDS.has(value.kind);
  }

  // Resolve a logical field name to the actual key present on the node.
  function resolveKey(kind, field, node) {
    const alias = ALIASES[kind] && ALIASES[kind][field];
    if (alias) {
      for (const key of alias) {
        if (Object.prototype.hasOwnProperty.call(node, key)) return key;
      }
      return null;
    }
    return Object.prototype.hasOwnProperty.call(node, field) ? field : null;
  }

  // ---------------------------------------------------------------------------
  // Traversal
  // ---------------------------------------------------------------------------
  function childKeys(kind) {
    const spec = SCHEMA[kind];
    if (!spec) return [];
    return Object.keys(spec).filter((k) => {
      const t = spec[k];
      return t === "node" || t === "node?" || t === "node[]" || t === "node[]?" || t === "any";
    });
  }

  // Enumerate the actual child values of a node, honoring aliases.
  function childValues(node) {
    const out = [];
    const spec = SCHEMA[node.kind];
    if (!spec) return out;
    for (const field of childKeys(node.kind)) {
      const key = resolveKey(node.kind, field, node) || field;
      const val = node[key];
      if (val === undefined) continue;
      out.push(val);
    }
    return out;
  }

  /**
   * Pre-order walk with enter/leave, pruning, and ancestor context.
   * visitor(node, ctx) where ctx = { parent, key, index, ancestors, depth, skip(), stop() }
   * Returning false from `enter` prunes the subtree.
   */
  function walk(node, visitor) {
    if (typeof visitor === "function") visitor = { enter: visitor };
    const enter = visitor.enter || null;
    const leave = visitor.leave || null;
    const ancestors = [];
    let stopped = false;

    function visit(value, parent, key, index) {
      if (stopped) return;
      if (Array.isArray(value)) {
        for (let i = 0; i < value.length && !stopped; i++) visit(value[i], parent, key, i);
        return;
      }
      if (!isNode(value)) return;

      let skip = false;
      const ctx = {
        parent, key, index, ancestors,
        depth: ancestors.length,
        skip() { skip = true; },
        stop() { stopped = true; },
      };

      if (enter && enter(value, ctx) === false) skip = true;

      if (!skip) {
        ancestors.push(value);
        for (const child of childValues(value)) visit(child, value, null, null);
        ancestors.pop();
      }

      if (leave) leave(value, ctx);
    }

    visit(node, null, null, null);
  }

  /** Post-order traversal (children before parents). */
  function walkLeave(node, visitor) {
    function visit(value, parent, key, index) {
      if (Array.isArray(value)) {
        for (let i = 0; i < value.length; i++) visit(value[i], parent, key, i);
        return;
      }
      if (!isNode(value)) return;
      for (const child of childValues(value)) visit(child, value, null, null);
      visitor(value, { parent, key, index });
    }
    visit(node, null, null, null);
  }

  function walkPost(node, visitor) { walkLeave(node, visitor); }

  /** Replace nodes in place. `replacer(node, ctx)` may return a replacement. */
  function transform(node, replacer) {
    function visit(value, parent, key, index) {
      if (Array.isArray(value)) {
        for (let i = 0; i < value.length; i++) {
          const r = visit(value[i], value, i, i);
          if (r !== undefined) value[i] = r;
        }
        return value;
      }
      if (!isNode(value)) return value;
      const spec = SCHEMA[value.kind] || {};
      for (const field of childKeys(value.kind)) {
        const key = resolveKey(value.kind, field, value) || field;
        if (value[key] === undefined) continue;
        const r = visit(value[key], value, key, null);
        if (r !== undefined) value[key] = r;
      }
      const out = replacer(value, { parent, key, index });
      return out === undefined ? value : out;
    }
    const result = visit(node, null, null, null);
    return result === undefined ? node : result;
  }

  // ---------------------------------------------------------------------------
  // Validation: collect ALL errors with paths, tolerating bare clause objects.
  // ---------------------------------------------------------------------------
  function validate(ast, options) {
    const errors = [];
    const opts = options || {};

    if (!isNode(ast) || ast.kind !== "Chunk") {
      throw new Error("AST root must be a Chunk");
    }

    function pathOf(ancestors, key, index) {
      const parts = [];
      for (const a of ancestors) parts.push(a.kind);
      parts.push(key == null ? "<root>" : String(key));
      if (index != null) parts.push("[" + index + "]");
      return parts.join(".");
    }

    function describe(v) {
      if (v === null) return "null";
      if (v === undefined) return "undefined";
      if (Array.isArray(v)) return "array";
      return typeof v;
    }

    const ancestors = [];

    // Validate a bare (kind-less) clause object as if it were `kind`.
    function checkBare(value, kind, label) {
      if (!value || typeof value !== "object") {
        errors.push(label + " must be an object");
        return;
      }
      const spec = SCHEMA[kind];
      ancestors.push({ kind });
      for (const field of Object.keys(spec)) {
        const type = spec[field];
        const fv = value[field];
        if (type === "node") {
          if (!isNode(fv)) errors.push(label + "." + field + " must be a node");
          else check(fv, kind, field, null);
        } else if (type === "node[]" || type === "node[]?") {
          if (!Array.isArray(fv)) errors.push(label + "." + field + " must be an array");
          else check(fv, kind, field, null);
        } else if (type === "node?") {
          if (fv != null && !isNode(fv)) errors.push(label + "." + field + " must be a node or nil");
          else if (fv != null) check(fv, kind, field, null);
        } else if (type === "any") {
          check(fv, kind, field, null);
        }
      }
      ancestors.pop();
    }

    function check(value, parentKind, key, index) {
      if (Array.isArray(value)) {
        for (let i = 0; i < value.length; i++) check(value[i], parentKind, key, i);
        return;
      }
      if (value == null) return;
      if (typeof value !== "object") return;

      // Bare clause objects (no kind) are allowed inside If.clauses / Table.fields.
      if (typeof value.kind !== "string") {
        if (parentKind === "If" && key === "clauses") { checkBare(value, "IfClause", "If.clauses[" + (index == null ? 0 : index) + "]"); return; }
        if (parentKind === "IfExpr" && key === "clauses") { checkBare(value, "IfExprClause", "IfExpr.clauses[" + (index == null ? 0 : index) + "]"); return; }
        if (parentKind === "Table" && key === "fields") { checkBare(value, "TableField", "Table.fields[" + (index == null ? 0 : index) + "]"); return; }
        errors.push("node at " + pathOf(ancestors, key, index) + " is missing a string `kind`");
        return;
      }
      if (!NODE_KINDS.has(value.kind)) {
        errors.push("unknown AST node kind `" + value.kind + "` at " + pathOf(ancestors, key, index));
        return;
      }

      const spec = SCHEMA[value.kind];
      ancestors.push(value);

      for (const field of Object.keys(spec)) {
        const type = spec[field];
        const actualKey = resolveKey(value.kind, field, value);
        const present = actualKey !== null;
        const fv = present ? value[actualKey] : undefined;

        // Required single node with no alias fallback -> must be present.
        if (!present) {
          if (type === "node") {
            errors.push(value.kind + " missing required field `" + field + "` at "
              + pathOf(ancestors.slice(0, -1), key, index));
          }
          continue;
        }

        if (type === "node[]" || type === "node[]?") {
          if (type === "node[]?" && fv == null) continue;
          if (!Array.isArray(fv)) {
            errors.push(value.kind + "." + actualKey + " must be an array");
          } else {
            for (let i = 0; i < fv.length; i++) {
              if (fv[i] != null && !isNode(fv[i]) && typeof fv[i] !== "object") {
                errors.push(value.kind + "." + actualKey + "[" + i + "] is not a valid node");
              }
            }
            check(fv, value.kind, actualKey, null);
          }
        } else if (type === "node") {
          if (!isNode(fv)) errors.push(value.kind + "." + actualKey + " must be a node, got " + describe(fv));
          else check(fv, value.kind, actualKey, null);
        } else if (type === "node?") {
          if (fv != null && !isNode(fv)) errors.push(value.kind + "." + actualKey + " must be a node or nil");
          else if (fv != null) check(fv, value.kind, actualKey, null);
        } else if (type === "any") {
          check(fv, value.kind, actualKey, null);
        }
      }

      // Kind-specific invariants.
      if (value.kind === "Name" && typeof value.name !== "string") {
        errors.push("Name.name must be a string");
      }
      if (value.kind === "Number" && typeof value.value !== "number"
          && typeof value.raw !== "string" && typeof value.text !== "string"
          && typeof value.v !== "number") {
        errors.push("Number must have a numeric `value` or string `raw`/`text`");
      }
      if (value.kind === "String") {
        const has = ["value", "raw", "text", "v"].some(k =>
          Object.prototype.hasOwnProperty.call(value, k) && typeof value[k] === "string");
        if (!has) errors.push("String must have a string `value`, `raw`, or `text`");
      }
      if (value.kind === "BinOp" && typeof value.op !== "string") errors.push("BinOp.op must be a string");
      if (value.kind === "UnOp" && typeof value.op !== "string") errors.push("UnOp.op must be a string");

      ancestors.pop();
    }

    check(ast, null, null, null);

    if (errors.length) {
      if (opts.throw === false) return errors;
      const err = new Error("AST validation failed:\n  " + errors.join("\n  "));
      err.errors = errors;
      throw err;
    }
    return opts.throw === false ? [] : ast;
  }

  // ---------------------------------------------------------------------------
  // Clone: iterative, cycle-safe, preserves undefined vs missing.
  // ---------------------------------------------------------------------------
  function clone(ast) {
    const map = new Map();
    function copy(value) {
      if (value === null || typeof value !== "object") return value;
      if (map.has(value)) return map.get(value);
      if (Array.isArray(value)) {
        const out = new Array(value.length);
        map.set(value, out);
        for (let i = 0; i < value.length; i++) out[i] = copy(value[i]);
        return out;
      }
      const out = {};
      map.set(value, out);
      for (const key of Object.keys(value)) {
        if (Object.prototype.hasOwnProperty.call(value, key)) out[key] = copy(value[key]);
      }
      return out;
    }
    return copy(ast);
  }

  // ---------------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------------
  function count(ast, predicate) {
    let n = 0;
    walk(ast, (node) => { if (!predicate || predicate(node)) n++; });
    return n;
  }
  function find(ast, predicate) {
    let found = null;
    walk(ast, (node, ctx) => {
      if (predicate(node)) { found = node; ctx.stop(); return false; }
    });
    return found;
  }
  function findAll(ast, predicate) {
    const out = [];
    walk(ast, (node) => { if (predicate(node)) out.push(node); });
    return out;
  }
  function contains(ast, predicate) { return find(ast, predicate) !== null; }

  /** Print the real key set per kind — use this to confirm your parser's shapes. */
  function dumpShapes(ast) {
    const seen = new Map();
    walk(ast, (node) => {
      if (!seen.has(node.kind)) seen.set(node.kind, Object.keys(node).filter(k => k !== "kind"));
    });
    for (const [kind, keys] of [...seen.entries()].sort()) {
      console.log(kind.padEnd(20), keys.join(", "));
    }
  }

  return {
    SCHEMA, ALIASES, NODE_KINDS,
    isNode, childKeys, childValues,
    walk, walkPost, walkLeave, transform,
    validate, clone,
    count, find, findAll, contains, dumpShapes,
  };
});