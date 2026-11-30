(function (root, factory) {
  const api = factory(typeof module !== "undefined" && module.exports ? {  } : {  });
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else {
    root.CrustfuscateFeatures = root.CrustfuscateFeatures || {};
    root.CrustfuscateFeatures.parser = api;
  }
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  // SECTION 3: PARSER
  //=====================================================================
  const BP = {
    "or": [1,1], "and": [2,2],
    "<": [3,3], ">": [3,3], "<=": [3,3], ">=": [3,3], "~=": [3,3], "==": [3,3],
    "|": [4,4], "~": [5,5], "&": [6,6],
    "<<": [7,7], ">>": [7,7],
    "..": [9,8],
    "+": [10,10], "-": [10,10],
    "*": [11,11], "/": [11,11], "//": [11,11], "%": [11,11],
    "^": [14,13],
  };
  const UNARY_PRIORITY = 12;
  const STMT_END = new Set(["end","else","elseif","until","eof"]);
  const MAX_EXPR_DEPTH = 500;

  class Parser {
    constructor(tokens) { this.tokens = tokens; this.pos = 0; this._depth = 0; }
    peek(off) { return this.tokens[this.pos + (off || 0)]; }
    next() { return this.tokens[this.pos++]; }
    check(type, value) {
      const t = this.peek();
      if (!t || t.type !== type) return false;
      if (value !== undefined && t.value !== value) return false;
      return true;
    }
    accept(type, value) { return this.check(type, value) ? this.next() : null; }
    expect(type, value) {
      if (this.check(type, value)) return this.next();
      const t = this.peek();
      throw new Error(`expected ${type}${value ? " " + value : ""} got ${t ? t.type : "?"} ${t ? JSON.stringify(t.value) : ""} line ${t ? t.line : 0}`);
    }

    parseChunk() {
      const body = [];
      while (!this.check("eof")) {
        const s = this.parseStatement();
        if (s) body.push(s);
      }
      return { kind: "Chunk", body };
    }

    parseBlock(stops) {
      const body = [];
      while (true) {
        const t = this.peek();
        if (t.type === "eof") break;
        if (t.type === "kw" && stops[t.value]) break;
        if (t.type === "kw" && t.value === "return") { body.push(this.parseReturn()); break; }
        const s = this.parseStatement();
        if (s) body.push(s);
      }
      return body;
    }

    parseStatement() {
      const t = this.peek();
      if (t.type === "op" && t.value === ";") { this.next(); return null; }
      if (t.type === "name" && (t.value === "type" ||
          (t.value === "export" && this.peek(1) && this.peek(1).type === "name" && this.peek(1).value === "type"))) {
        return this.parseTypeAlias();
      }
      if (t.type === "kw") {
        const v = t.value;
        if (v === "local") return this.parseLocal();
        if (v === "if") return this.parseIf();
        if (v === "while") return this.parseWhile();
        if (v === "repeat") return this.parseRepeat();
        if (v === "do") {
          this.next();
          const b = this.parseBlock({ end: true });
          this.expect("kw", "end");
          return { kind: "Do", body: b };
        }
        if (v === "for") return this.parseFor();
        if (v === "function") return this.parseFunctionDecl();
        if (v === "break") { this.next(); return { kind: "Break" }; }
        if (v === "continue") { this.next(); return { kind: "Continue" }; }
        if (v === "goto") { this.next(); return { kind: "Goto", label: this.expect("name").value }; }
        if (v === "return") return this.parseReturn();
      }
      if (t.type === "op" && t.value === "::") {
        this.next();
        const n = this.expect("name").value;
        this.expect("op", "::");
        return { kind: "Label", name: n };
      }
      const expr = this.parseExpr();
      if (this.check("op", "=") || this.check("op", ",")) {
        const targets = [expr];
        while (this.accept("op", ",")) targets.push(this.parseExpr());
        this.expect("op", "=");
        const exprs = [this.parseExpr()];
        while (this.accept("op", ",")) exprs.push(this.parseExpr());
        for (const tg of targets) {
          if (tg.kind !== "Name" && tg.kind !== "Index") {
            throw new Error("invalid assignment target at line " + t.line);
          }
        }
        return { kind: "Assign", targets, exprs };
      }
      const COMPOUND = { "+=": "+", "-=": "-", "*=": "*", "/=": "/", "%=": "%", "^=": "^", "..=": ".." };
      const t2 = this.peek();
      if (t2.type === "op" && COMPOUND[t2.value]) {
        this.next();
        return { kind: "Assign", targets: [expr],
          exprs: [{ kind: "BinOp", op: COMPOUND[t2.value], l: expr, r: this.parseExpr() }] };
      }
      if (expr.kind === "CallExpr" || expr.kind === "MethodCall") {
        return { kind: "ExprStat", expr };
      }
      throw new Error("unexpected statement at line " + t.line);
    }

    parseReturn() {
      this.expect("kw", "return");
      const exprs = [];
      if (!(this.check("eof") ||
            (this.peek().type === "kw" && STMT_END.has(this.peek().value)) ||
            this.check("op", ";"))) {
        exprs.push(this.parseExpr());
        while (this.accept("op", ",")) exprs.push(this.parseExpr());
      }
      this.accept("op", ";");
      return { kind: "Return", exprs };
    }

    parseLocal() {
      this.expect("kw", "local");
      if (this.check("kw", "function")) {
        this.next();
        const n = this.expect("name").value;
        return { kind: "LocalFunction", name: n, func: this.parseFunctionBody() };
      }
      const names = [this.expect("name").value];
      const attributes = [this.parseLocalAttribute()];
      const types = [];
      types.push(this.accept("op", ":") ? this.parseTypeText({ stopValues: [",", "="] }) : null);
      while (this.accept("op", ",")) {
        names.push(this.expect("name").value);
        attributes.push(this.parseLocalAttribute());
        types.push(this.accept("op", ":") ? this.parseTypeText({ stopValues: [",", "="] }) : null);
      }
      const exprs = [];
      if (this.accept("op", "=")) {
        exprs.push(this.parseExpr());
        while (this.accept("op", ",")) exprs.push(this.parseExpr());
      }
      return { kind: "Local", names, attributes, types, exprs };
    }

    parseLocalAttribute() {
      if (!this.accept("op", "<")) return null;
      const attribute = this.expect("name").value;
      if (attribute !== "const" && attribute !== "close") {
        throw new Error("unknown local attribute " + JSON.stringify(attribute));
      }
      this.expect("op", ">");
      return attribute;
    }

    parseIf() {
      this.expect("kw", "if");
      const clauses = [];
      clauses.push({ cond: this.parseExpr() });
      this.expect("kw", "then");
      clauses[0].body = this.parseBlock({ elseif: true, else: true, end: true });
      while (this.accept("kw", "elseif")) {
        const c = { cond: this.parseExpr() };
        this.expect("kw", "then");
        c.body = this.parseBlock({ elseif: true, else: true, end: true });
        clauses.push(c);
      }
      let orelse = null;
      if (this.accept("kw", "else")) orelse = this.parseBlock({ end: true });
      this.expect("kw", "end");
      return { kind: "If", clauses, orelse };
    }

    parseWhile() {
      this.expect("kw", "while");
      const cond = this.parseExpr();
      this.expect("kw", "do");
      const body = this.parseBlock({ end: true });
      this.expect("kw", "end");
      return { kind: "While", cond, body };
    }

    parseRepeat() {
      this.expect("kw", "repeat");
      const body = this.parseBlock({ until: true });
      this.expect("kw", "until");
      return { kind: "Repeat", body, cond: this.parseExpr() };
    }

    parseFor() {
      this.expect("kw", "for");
      const first = this.expect("name").value;
      if (this.check("op", "=")) {
        this.next();
        const from = this.parseExpr();
        this.expect("op", ",");
        const to = this.parseExpr();
        let step = null;
        if (this.accept("op", ",")) step = this.parseExpr();
        this.expect("kw", "do");
        const body = this.parseBlock({ end: true });
        this.expect("kw", "end");
        return { kind: "NumFor", var: first, from, to, step, body };
      }
      const names = [first];
      while (this.accept("op", ",")) names.push(this.expect("name").value);
      this.expect("kw", "in");
      const exprs = [this.parseExpr()];
      while (this.accept("op", ",")) exprs.push(this.parseExpr());
      this.expect("kw", "do");
      const body = this.parseBlock({ end: true });
      this.expect("kw", "end");
      return { kind: "GenFor", names, exprs, body };
    }

    parseFunctionDecl() {
      this.expect("kw", "function");
      let name = { kind: "Name", name: this.expect("name").value };
      while (this.check("op", ".")) {
        this.next();
        name = { kind: "Index", obj: name, key: { kind: "String", v: this.expect("name").value } };
      }
      let method = false;
      if (this.accept("op", ":")) {
        method = true;
        name = { kind: "Index", obj: name, key: { kind: "String", v: this.expect("name").value } };
      }
      return { kind: "FunctionDecl", name, func: this.parseFunctionBody(method) };
    }

    parseFunctionBody(isMethod) {
      const genericParams = this.parseGenericParams();
      this.expect("op", "(");
      const params = isMethod ? ["self"] : [];
      const paramTypes = isMethod ? [null] : [];
      let isVararg = false;
      if (!this.check("op", ")")) {
        do {
          if (this.check("op", "...")) {
            this.next();
            isVararg = true;
            if (this.accept("op", ":")) paramTypes.push(this.parseTypeText({ stopValues: [",", ")"] }));
            break;
          }
          params.push(this.expect("name").value);
          paramTypes.push(this.accept("op", ":") ? this.parseTypeText({ stopValues: [",", ")"] }) : null);
        } while (this.accept("op", ","));
      }
      this.expect("op", ")");
      const returnType = this.accept("op", ":")
        ? this.parseTypeText({ stopAtLineBreak: true, stopAtBlockStart: true })
        : null;
      const body = this.parseBlock({ end: true });
      this.expect("kw", "end");
      return { kind: "Function", params, paramTypes, returnType, genericParams, isVararg, body };
    }

    parseGenericParams() {
      const params = [];
      if (!this.accept("op", "<")) return params;
      do {
        const name = this.expect("name").value;
        const constraint = this.accept("op", ":")
          ? this.parseTypeText({ stopValues: [",", ">"] })
          : null;
        params.push({ name, constraint });
      } while (this.accept("op", ","));
      this.expect("op", ">");
      return params;
    }

    parseTypeAlias() {
      const exported = this.peek().value === "export";
      if (exported) this.next();
      this.expect("name", "type");
      const name = this.expect("name").value;
      const genericParams = [];
      if (this.accept("op", "<")) {
        let current = "";
        let depth = 1;
        while (depth > 0) {
          const token = this.peek();
          if (!token || token.type === "eof") throw new Error("unterminated type parameter list");
          this.next();
          if (token.type === "op" && token.value === "<") depth++;
          else if (token.type === "op" && token.value === ">") depth--;
          if (depth === 0) {
            if (current.trim()) genericParams.push(current.trim());
          } else if (depth === 1 && token.type === "op" && token.value === ",") {
            genericParams.push(current.trim());
            current = "";
          } else {
            current += token.value + " ";
          }
        }
      }
      this.expect("op", "=");
      const typeText = this.parseTypeText({ stopAtLineBreak: true, stopValues: [";"] });
      this.accept("op", ";");
      return { kind: "TypeAlias", name, exported, genericParams, typeText };
    }

    parseTypeText(options) {
      options = options || {};
      const parts = [];
      const firstLine = this.peek().line;
      const delimiters = [];
      const closing = { ")": "(", "]": "[", "}": "{" , ">": "<" };
      const opening = new Set(["(", "[", "{", "<"]);
      const blockStarts = new Set(["local", "return", "if", "while", "repeat", "for", "do", "function", "break", "continue", "goto", "type", "export", "else", "elseif", "then", "end", "until"]);
      const expressionOperators = new Set([
        "+", "-", "*", "/", "//", "%", "^", "..", "==", "~=", "<", ">",
        "<=", ">=", "<<", ">>",
      ]);
      while (!this.check("eof")) {
        const token = this.peek();
        if (delimiters.length === 0) {
          if (options.stopValues && options.stopValues.indexOf(token.value) !== -1) break;
          if (options.stopAtLineBreak && token.line > firstLine) break;
          if (options.stopAtBlockStart && token.type === "kw" && blockStarts.has(token.value)) break;
          if (options.stopAtExpressionOperator &&
              ((token.type === "op" && expressionOperators.has(token.value)) ||
               (token.type === "kw" && (token.value === "and" || token.value === "or")))) break;
        }
        this.next();
        if (token.type === "op" && opening.has(token.value)) delimiters.push(token.value);
        else if (token.type === "op" && closing[token.value] && delimiters[delimiters.length - 1] === closing[token.value]) delimiters.pop();
        parts.push(token.value);
      }
      if (parts.length === 0) throw new Error("expected type annotation at line " + firstLine);
      return parts.join(" ");
    }

    parseExpr(limit) {
      limit = limit || 0;
      if (++this._depth > MAX_EXPR_DEPTH) {
        this._depth--;
        throw new Error("expression too deeply nested (max " + MAX_EXPR_DEPTH + ")");
      }
      try {
        let e;
        const t = this.peek();
        if ((t.type === "op" && (t.value === "-" || t.value === "#" || t.value === "~")) ||
            (t.type === "kw" && t.value === "not")) {
          this.next();
          e = { kind: "UnOp", op: t.value, e: this.parseExpr(UNARY_PRIORITY) };
        } else {
          e = this.parseSimpleExpr();
        }
        while (true) {
          const op = this.peek();
          let opv;
          if (op.type === "op") opv = op.value;
          else if (op.type === "kw" && (op.value === "and" || op.value === "or")) opv = op.value;
          else break;
          if (opv === "::") {
            this.next();
            e = { kind: "Cast", expr: e, type: this.parseTypeText({
              stopValues: [",", ")", "]", ";"],
              stopAtBlockStart: true,
              stopAtExpressionOperator: true,
            }) };
            continue;
          }
          const prio = BP[opv];
          if (!prio || prio[0] <= limit) break;
          this.next();
          e = { kind: "BinOp", op: opv, l: e, r: this.parseExpr(prio[1]) };
        }
        return e;
      } finally {
        this._depth--;
      }
    }

    parseSimpleExpr() {
      const t = this.peek();
      if (t.type === "number") { this.next(); return { kind: "Number", v: t.value }; }
      if (t.type === "string") { this.next(); return { kind: "String", v: t.value }; }
      if (t.type === "interp") {
        this.next();
        const parts = t.value.map(part => {
          if (part.type === "text") return { kind: "String", v: part.value };
          const parser = new Parser(part.tokens);
          const expression = parser.parseExpr();
          parser.expect("eof");
          return expression;
        });
        return { kind: "InterpolatedString", parts };
      }
      if (t.type === "kw") {
        if (t.value === "nil") { this.next(); return { kind: "Nil" }; }
        if (t.value === "true") { this.next(); return { kind: "True" }; }
        if (t.value === "false") { this.next(); return { kind: "False" }; }
        if (t.value === "function") { this.next(); return this.parseFunctionBody(false); }
        if (t.value === "if") return this.parseIfExpression();
      }
      if (t.type === "op" && t.value === "...") { this.next(); return { kind: "Vararg" }; }
      if (t.type === "op" && t.value === "{") return this.parseTable();
      if (t.type === "op" && t.value === "(") {
        this.next();
        const e = this.parseExpr();
        this.expect("op", ")");
        return { kind: "Paren", e };
      }
      if (t.type === "name") {
        this.next();
        let e = { kind: "Name", name: t.value };
        while (true) {
          const s = this.peek();
          if (s.type === "op" && s.value === ".") {
            this.next();
            e = { kind: "Index", obj: e, key: { kind: "String", v: this.expect("name").value } };
          } else if (s.type === "op" && s.value === "[") {
            this.next();
            const k = this.parseExpr();
            this.expect("op", "]");
            e = { kind: "Index", obj: e, key: k };
          } else if (s.type === "op" && s.value === ":") {
            this.next();
            e = { kind: "MethodCall", obj: e, name: this.expect("name").value, args: this.parseArgs() };
          } else if (s.type === "op" && (s.value === "(" || s.value === "{")) {
            e = { kind: "CallExpr", fn: e, args: this.parseArgs() };
          } else if (s.type === "string") {
            this.next();
            e = { kind: "CallExpr", fn: e, args: [{ kind: "String", v: s.value }] };
          } else break;
        }
        return e;
      }
      throw new Error(`unexpected ${t.type} ${JSON.stringify(t.value)} line ${t.line}`);
    }

    parseIfExpression() {
      this.expect("kw", "if");
      const clauses = [];
      clauses.push({ cond: this.parseExpr() });
      this.expect("kw", "then");
      clauses[0].value = this.parseExpr();
      while (this.accept("kw", "elseif")) {
        const clause = { cond: this.parseExpr() };
        this.expect("kw", "then");
        clause.value = this.parseExpr();
        clauses.push(clause);
      }
      this.expect("kw", "else");
      return { kind: "IfExpr", clauses, elseValue: this.parseExpr() };
    }

    parseArgs() {
      const t = this.peek();
      if (t.type === "string") { this.next(); return [{ kind: "String", v: t.value }]; }
      if (t.type === "op" && t.value === "{") return [this.parseTable()];
      if (t.type === "op" && t.value === "(") {
        this.next();
        const args = [];
        if (!this.check("op", ")")) {
          args.push(this.parseExpr());
          while (this.accept("op", ",")) args.push(this.parseExpr());
        }
        this.expect("op", ")");
        return args;
      }
      throw new Error("expected args at line " + t.line);
    }

    parseTable() {
      this.expect("op", "{");
      const fields = [];
      while (!this.check("op", "}")) {
        if (this.check("op", "[")) {
          this.next();
          const k = this.parseExpr();
          this.expect("op", "]");
          this.expect("op", "=");
          fields.push({ ftype: "expr", k, v: this.parseExpr() });
        } else if (this.check("name") && this.peek(1) && this.peek(1).type === "op" && this.peek(1).value === "=") {
          const k = this.next().value;
          this.next();
          fields.push({ ftype: "named", k, v: this.parseExpr() });
        } else {
          fields.push({ ftype: "pos", v: this.parseExpr() });
        }
        if (!(this.accept("op", ",") || this.accept("op", ";"))) break;
      }
      this.expect("op", "}");
      return { kind: "Table", fields };
    }
  }

  //=====================================================================
  // 
  return { Parser };
});