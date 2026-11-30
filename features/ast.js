(function (root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else {
    root.CrustfuscateFeatures = root.CrustfuscateFeatures || {};
    root.CrustfuscateFeatures.ast = api;
  }
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const NODE_KINDS = new Set([
    "Chunk", "Do", "Local", "LocalFunction", "Assign", "If", "While",
    "Repeat", "NumFor", "GenFor", "FunctionDecl", "Function", "Break",
    "Continue", "Goto", "Label", "Return", "ExprStat", "TypeAlias", "Number", "String",
    "InterpolatedString", "Nil", "True", "False", "Name", "Paren", "Vararg", "UnOp", "BinOp", "Cast",
    "IfExpr",
    "Index", "Table", "CallExpr", "MethodCall",
  ]);

  function walk(node, visitor) {
    const seen = new Set();
    function visit(value, parent, key) {
      if (!value || typeof value !== "object" || seen.has(value)) return;
      seen.add(value);
      if (Array.isArray(value)) {
        for (let i = 0; i < value.length; i++) visit(value[i], value, i);
        return;
      }
      if (typeof value.kind === "string") visitor(value, parent, key);
      for (const childKey of Object.keys(value)) {
        if (childKey !== "kind") visit(value[childKey], value, childKey);
      }
    }
    visit(node, null, null);
  }

  function validate(ast) {
    if (!ast || ast.kind !== "Chunk") throw new Error("AST root must be a Chunk");
    walk(ast, function (node) {
      if (!NODE_KINDS.has(node.kind)) throw new Error("unknown AST node kind: " + node.kind);
    });
    return ast;
  }

  function clone(ast) {
    if (Array.isArray(ast)) return ast.map(clone);
    if (!ast || typeof ast !== "object") return ast;
    const copy = {};
    for (const key of Object.keys(ast)) copy[key] = clone(ast[key]);
    return copy;
  }

  return { NODE_KINDS, walk, validate, clone };
});
