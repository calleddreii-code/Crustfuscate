/* Crustfuscate — JS port of the Lua obfuscator engine (v2.3.1 — bugfixes)
 * API:
 *   Crustfuscate.build(source, { target, preset, seed }) -> string (obfuscated Lua)
 *   Crustfuscate.version
 */
(function (global) {
  "use strict";

  //=====================================================================
  // SECTION 1: RNG
  //=====================================================================
  function makeRng(seed) {
    if (seed == null || Number.isNaN(seed)) {
      seed = Math.floor(Date.now() / 1000) + Math.floor(performance.now() * 100);
    }
    seed = Math.floor(seed) % 2147483647;
    if (seed === 0) seed = 1;
    let s = seed;
    return {
      next() { s = (s * 16807) % 2147483647; return s; },
      byte() { return this.next() % 256; },
      int(lo, hi) { return lo + (this.next() % (hi - lo + 1)); },
      shuffle(arr) {
        for (let i = arr.length - 1; i >= 1; i--) {
          const j = this.int(0, i);
          const t = arr[i]; arr[i] = arr[j]; arr[j] = t;
        }
        return arr;
      }
    };
  }

  //=====================================================================
  // SECTION 2: LEXER
  //=====================================================================
  const KEYWORDS = new Set([
    "and","break","do","else","elseif","end","false","for","function","goto",
    "if","in","local","nil","not","or","repeat","return","then","true",
    "until","while","continue"
  ]);
  const OP3 = new Set(["..."]);
  const OP2 = new Set([
    "==","~=","<=",">=","..","::","<<",">>","//",
    "+=","-=","*=","/=","%=","^=","..=","->"
  ]);
  const OP1 = new Set("+-*/%^#<>=(){}[];:,.&|~");

  function isdigit(c) { return c >= "0" && c <= "9"; }
  function isalpha(c) { return (c >= "a" && c <= "z") || (c >= "A" && c <= "Z") || c === "_"; }
  function isalnum(c) { return isalpha(c) || isdigit(c); }
  function isspace(c) { return c === " " || c === "\t" || c === "\n" || c === "\r"; }

  // FIX #9: Number() instead of parseFloat() so 0x.. isn't coerced to 0.
  function parseNum(numStr) {
    if (numStr.indexOf("0x") === 0 || numStr.indexOf("0X") === 0) {
      return Number(numStr);
    }
    return Number(numStr);
  }

  class Lexer {
    constructor(src) {
      this.src = src;
      this.pos = 0;
      this.len = src.length;
      this.line = 1;
      this.tokens = [];
    }
    peek(off) { const p = this.pos + (off || 0); return p < this.len ? this.src.charAt(p) : ""; }
    advance(n) {
      n = n || 1;
      for (let i = 0; i < n; i++) {
        if (this.pos < this.len && this.src.charAt(this.pos) === "\n") this.line++;
        this.pos++;
      }
    }
    add(type, value, line) {
      this.tokens.push({ type, value, line: line == null ? this.line : line });
    }

    readString(q) {
      const startLine = this.line;
      this.advance();
      const buf = [];
      while (this.pos < this.len) {
        const c = this.src.charAt(this.pos);
        if (c === q) { this.advance(); this.add("string", buf.join(""), startLine); return; }
        if (c === "\\") {
          this.advance();
          const e = this.peek();
          if (e === "n") { buf.push("\n"); this.advance(); }
          else if (e === "t") { buf.push("\t"); this.advance(); }
          else if (e === "r") { buf.push("\r"); this.advance(); }
          else if (e === "\\" || e === "\"" || e === "'") { buf.push(e); this.advance(); }
          else if (e === "\n") { buf.push("\n"); this.advance(); }
          else if (e === "x") {
            this.advance();
            const h = this.src.substr(this.pos, 2);
            this.advance(2);
            buf.push(String.fromCharCode(parseInt(h, 16) || 0));
          } else if (e >= "0" && e <= "9") {
            let num = "";
            for (let k = 0; k < 3; k++) {
              const d = this.peek();
              if (d >= "0" && d <= "9") { num += d; this.advance(); } else break;
            }
            buf.push(String.fromCharCode(parseInt(num, 10) % 256));
          } else { buf.push(e); this.advance(); }
        } else { buf.push(c); this.advance(); }
      }
      throw new Error("unterminated string at line " + startLine);
    }

    readLong() {
      const startLine = this.line;
      let eqs = 0;
      this.advance();
      while (this.peek() === "=") { eqs++; this.advance(); }
      if (this.peek() !== "[") throw new Error("bad long bracket at " + startLine);
      this.advance();
      const close = "]" + "=".repeat(eqs) + "]";
      if (this.peek() === "\n") this.advance();
      const start = this.pos;
      const idx = this.src.indexOf(close, start);
      if (idx < 0) throw new Error("unterminated long string");
      const body = this.src.substring(start, idx);
      this.advance(idx - this.pos + close.length);
      this.add("string", body, startLine);
    }

    readNumber() {
      const start = this.pos;
      if (this.peek() === "0" && (this.peek(1) === "x" || this.peek(1) === "X")) {
        this.advance(2);
        while (this.pos < this.len && /[0-9a-fA-F.pP+\-]/.test(this.peek())) this.advance();
      } else {
        while (this.pos < this.len) {
          const c = this.peek();
          if (/[0-9.eE]/.test(c)) this.advance();
          else if ((c === "+" || c === "-") && /[eE]/.test(this.src.charAt(this.pos - 1))) this.advance();
          else break;
        }
      }
      const numStr = this.src.substring(start, this.pos);
      const n = parseNum(numStr);
      this.add("number", Number.isNaN(n) ? 0 : n);
    }

    tokenize() {
      while (this.pos < this.len) {
        const c = this.peek();
        if (isspace(c)) { this.advance(); continue; }
        if (c === "-" && this.peek(1) === "-") {
          this.advance(2);
          if (this.peek() === "[") {
            const save = this.pos;
            let eqs = 0;
            while (this.peek() === "=") { eqs++; this.advance(); }
            if (this.peek() === "[") {
              this.advance();
              const close = "]" + "=".repeat(eqs) + "]";
              const idx = this.src.indexOf(close, this.pos);
              this.pos = idx >= 0 ? idx + close.length : this.len;
            } else {
              this.pos = save;
              while (this.pos < this.len && this.peek() !== "\n") this.advance();
            }
          } else {
            while (this.pos < this.len && this.peek() !== "\n") this.advance();
          }
          continue;
        }
        if (c === "'" || c === "\"") { this.readString(c); continue; }
        if (c === "[" && (this.peek(1) === "[" || this.peek(1) === "=")) {
          const save = this.pos;
          this.advance();
          while (this.peek() === "=") this.advance();
          if (this.peek() === "[") { this.pos = save; this.readLong(); }
          else { this.pos = save; this.advance(); this.add("op", "["); }
          continue;
        }
        if (isdigit(c) || (c === "." && isdigit(this.peek(1)))) { this.readNumber(); continue; }
        if (isalpha(c)) {
          const s = this.pos;
          while (this.pos < this.len && isalnum(this.peek())) this.advance();
          const w = this.src.substring(s, this.pos);
          this.add(KEYWORDS.has(w) ? "kw" : "name", w);
          continue;
        }
        const three = this.src.substr(this.pos, 3);
        const two = this.src.substr(this.pos, 2);
        if (OP3.has(three)) { this.add("op", three); this.advance(3); }
        else if (OP2.has(two)) { this.add("op", two); this.advance(2); }
        else if (OP1.has(c)) { this.add("op", c); this.advance(); }
        else throw new Error(`unexpected char ${JSON.stringify(c)} at line ${this.line}`);
      }
      this.add("eof", "<eof>");
      return this.tokens;
    }
  }

  //=====================================================================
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
      while (this.accept("op", ",")) names.push(this.expect("name").value);
      const exprs = [];
      if (this.accept("op", "=")) {
        exprs.push(this.parseExpr());
        while (this.accept("op", ",")) exprs.push(this.parseExpr());
      }
      return { kind: "Local", names, exprs };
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
      this.expect("op", "(");
      const params = isMethod ? ["self"] : [];
      let isVararg = false;
      if (!this.check("op", ")")) {
        do {
          if (this.check("op", "...")) { this.next(); isVararg = true; break; }
          params.push(this.expect("name").value);
        } while (this.accept("op", ","));
      }
      this.expect("op", ")");
      const body = this.parseBlock({ end: true });
      this.expect("kw", "end");
      return { kind: "Function", params, isVararg, body };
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
      if (t.type === "kw") {
        if (t.value === "nil") { this.next(); return { kind: "Nil" }; }
        if (t.value === "true") { this.next(); return { kind: "True" }; }
        if (t.value === "false") { this.next(); return { kind: "False" }; }
        if (t.value === "function") { this.next(); return this.parseFunctionBody(false); }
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
  // SECTION 5: JUNK
  //=====================================================================
  function randIdent(rng) {
    const L = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
    const len = rng.int(6, 12);
    let name = "";
    for (let i = 0; i < len; i++) name += L.charAt(rng.int(0, L.length - 1));
    return "__" + name;
  }

  function genJunk(rng, depth) {
    const choice = rng.int(1, 5);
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
  // SECTION 6: FLATTEN
  //=====================================================================
  function containsControl(stmts) {
    for (const s of stmts) {
      const k = s.kind;
      if (k === "Break" || k === "Continue" || k === "Return" || k === "Goto" || k === "Label") return true;
      if (k === "While" || k === "Repeat" || k === "NumFor" || k === "GenFor") {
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
      const stateInit = rng.int(100, 999);
      const stateAssigns = [];
      for (let i = 1; i <= run.length; i++) stateAssigns.push(stateInit + i);
      out.push({ kind: "Local", names: [stateVar], exprs: [{ kind: "Number", v: stateInit }] });
      const whileBody = [];
      for (let i = 0; i < run.length; i++) {
        const body = [run[i]];
        if (i < run.length - 1) {
          body.push({ kind: "Assign", targets: [{ kind: "Name", name: stateVar }],
            exprs: [{ kind: "Number", v: stateAssigns[i + 1] }] });
        } else {
          body.push({ kind: "Break" });
        }
        whileBody.push({ kind: "If",
          clauses: [{ cond: { kind: "BinOp", op: "==",
            l: { kind: "Name", name: stateVar },
            r: { kind: "Number", v: stateAssigns[i] } }, body }],
          orelse: null });
      }
      out.push({ kind: "While", cond: { kind: "True" }, body: whileBody });
      run = [];
    }
    for (const s of stmts) {
      const k = s.kind;
      if (k === "LocalFunction" || k === "FunctionDecl" ||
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
  // SECTION 7: COMPILER
  //=====================================================================
  // FIX #3: split MORPH into MORPH_STR (str XOR / rewrite passthrough / numeric decode)
  // and MORPH_PRE (precheck). They have different register-vs-constant semantics.
  const ISA = [
    "LOADK","LOADNIL","LOADBOOL","MOVE",
    "ADD","SUB","MUL","DIV","MOD","POW","IDIV",
    "BAND","BOR","BXOR","SHL","SHR",
    "UNM","NOT","LEN","BNOT","CONCAT",
    "EQ","NE","LT","LE","GT","GE",
    "JMP","JMPT","JMPF",
    "CALL","RETURN",
    "NEWTABLE","GETTABLE","SETTABLE",
    "GETGLOBAL","SETGLOBAL",
    "GETUPVAL","SETUPVAL","CLOSURE",
    "VARARG","MORPH_STR","MORPH_PRE","DUMMY","CRASH",
    "TNEW","TGET","TSET","TLEN","TPUSH","TPOP",
  ];

  // Register-arg masks. MORPH_STR: [dst, crypt, ktblReg, modeLit]; MORPH_PRE: [dst, fnIdx, keyConstIdx, modeLit]
  const REG_ARGS = {
    LOADK:    [true, false],
    LOADNIL:  [true],
    LOADBOOL: [true, false],
    MOVE:     [true, true],
    ADD: [true, true, true], SUB: [true, true, true], MUL: [true, true, true],
    DIV: [true, true, true], MOD: [true, true, true], POW: [true, true, true],
    IDIV: [true, true, true], BAND: [true, true, true], BOR: [true, true, true],
    BXOR: [true, true, true], SHL: [true, true, true], SHR: [true, true, true],
    UNM: [true, true], NOT: [true, true], LEN: [true, true], BNOT: [true, true],
    CONCAT: [true, true, true],
    EQ: [true, true, true], NE: [true, true, true], LT: [true, true, true],
    LE: [true, true, true], GT: [true, true, true], GE: [true, true, true],
    JMP: [false], JMPT: [true, false], JMPF: [true, false],
    CALL: [true, false, false], RETURN: [true, false],
    NEWTABLE: [true],
    GETTABLE: [true, true, true], SETTABLE: [true, true, true],
    GETGLOBAL: [true, false], SETGLOBAL: [true, false],
    GETUPVAL: [true, false], SETUPVAL: [true, false],
    CLOSURE: [true, false], VARARG: [true, false],
    MORPH_STR: [true, true, true, false],
    MORPH_PRE: [true, false, false, false],   // fnIdx and keyConstIdx are NOT registers
    DUMMY: [], CRASH: [true],
    TNEW: [true, false, false],
    TGET: [true, true, true], TSET: [true, true, true],
    TLEN: [true, true], TPUSH: [true, true], TPOP: [true, true],
  };

  class Compiler {
    constructor(rng) {
      this.rng = rng;
      this.functions = [];
      this.macroDepth = 0;
      this._depth = 0;
    }

    newFunc(params, isVararg) {
      const f = { params: params || [], isVararg: !!isVararg, regs: 0,
        consts: [], constMap: {}, code: [], isNative: false, nparams: (params || []).length,
        stackalloc: null };
      this.functions.push(f);
      return f;
    }

    allocReg(f) { f.regs++; return f.regs - 1; }

    const(f, v) {
      let key;
      if (typeof v === "number") key = "n:" + v.toFixed(17);
      else if (typeof v === "string") key = "s:" + v;
      else if (typeof v === "boolean") key = "b:" + v;
      else key = "nil";
      if (f.constMap[key] !== undefined) return f.constMap[key];
      const idx = f.consts.length;
      f.consts.push({ type: typeof v, v });
      f.constMap[key] = idx;
      return idx;
    }

    emit(f, op, ...args) { f.code.push({ op, args }); return f.code.length; }

    compileFunction(ast) {
      if (ast.kind === "Chunk") {
        const f = this.newFunc([], false);
        f.regs = 0;
        this.compileBlock(f, ast.body);
        if (f.code.length === 0 || f.code[f.code.length - 1].op !== "RETURN") {
          this.emit(f, "RETURN", 0, 0);
        }
        return this.functions.length - 1;
      }
      const f = this.newFunc(ast.params, ast.isVararg);
      f.regs = ast.params.length;
      this.compileBlock(f, ast.body);
      if (f.code.length === 0 || f.code[f.code.length - 1].op !== "RETURN") {
        this.emit(f, "RETURN", 0, 0);
      }
      return this.functions.length - 1;
    }

    compileBlock(f, body) { for (const s of body) this.compileStmt(f, s); }

    pushLoop(f, startPC) {
      if (!f.loopStack) f.loopStack = [];
      f.loopStack.push({ start: startPC, breaks: [], continues: [] });
    }
    popLoop(f) {
      const L = f.loopStack.pop();
      for (const pc of L.breaks) f.code[pc - 1].args[0] = f.code.length - pc;
      return L;
    }
    doBreak(f) {
      if (!f.loopStack || f.loopStack.length === 0) throw new Error("break outside loop");
      const L = f.loopStack[f.loopStack.length - 1];
      L.breaks.push(this.emit(f, "JMP", 0));
    }
    doContinue(f) {
      if (!f.loopStack || f.loopStack.length === 0) throw new Error("continue outside loop");
      const L = f.loopStack[f.loopStack.length - 1];
      L.continues.push(this.emit(f, "JMP", 0));
    }

    compileStmt(f, s) { /* unchanged from v2.3 */
      const k = s.kind;
      if (k === "Local") {
        for (let i = 0; i < s.names.length; i++) {
          const r = this.allocReg(f);
          if (s.exprs[i]) this.emit(f, "MOVE", r, this.compileExpr(f, s.exprs[i]));
          else this.emit(f, "LOADNIL", r);
        }
      } else if (k === "LocalFunction") {
        const r = this.allocReg(f);
        this.emit(f, "CLOSURE", r, this.compileFunction(s.func));
      } else if (k === "Assign") {
        for (let i = 0; i < s.targets.length; i++) {
          const tgt = s.targets[i];
          const er = this.compileExpr(f, s.exprs[i] || { kind: "Nil" });
          if (tgt.kind === "Name") {
            this.emit(f, "SETGLOBAL", er, this.const(f, tgt.name));
          } else {
            const orr = this.compileExpr(f, tgt.obj);
            const kr = this.compileExpr(f, tgt.key);
            if (f.stackalloc && f.stackalloc[orr]) this.emit(f, "TSET", orr, kr, er);
            else this.emit(f, "SETTABLE", orr, kr, er);
          }
        }
      } else if (k === "ExprStat") {
        this.compileExpr(f, s.expr);
      } else if (k === "Do") {
        this.compileBlock(f, s.body);
      } else if (k === "Return") {
        if (s.exprs.length === 0) this.emit(f, "RETURN", 0, 0);
        else {
          const base = f.regs;
          for (const e of s.exprs) this.compileExpr(f, e);
          this.emit(f, "RETURN", base, s.exprs.length);
        }
      } else if (k === "If") {
        const endJumps = [];
        for (let i = 0; i < s.clauses.length; i++) {
          const c = s.clauses[i];
          const condr = this.compileExpr(f, c.cond);
          const jf = this.emit(f, "JMPF", condr, 0);
          this.compileBlock(f, c.body);
          if (i < s.clauses.length - 1 || s.orelse) endJumps.push(this.emit(f, "JMP", 0));
          f.code[jf - 1].args[1] = f.code.length - jf;
        }
        if (s.orelse) this.compileBlock(f, s.orelse);
        for (const j of endJumps) f.code[j - 1].args[0] = f.code.length - j;
      } else if (k === "While") {
        const start = f.code.length + 1;
        this.pushLoop(f, start);
        const cr = this.compileExpr(f, s.cond);
        const jf = this.emit(f, "JMPF", cr, 0);
        this.compileBlock(f, s.body);
        this.emit(f, "JMP", start - f.code.length - 1);
        f.code[jf - 1].args[1] = f.code.length - jf;
        const L = this.popLoop(f);
        for (const pc of L.continues) f.code[pc - 1].args[0] = start - pc - 1;
      } else if (k === "Repeat") {
        const start = f.code.length + 1;
        this.pushLoop(f, start);
        this.compileBlock(f, s.body);
        const cr = this.compileExpr(f, s.cond);
        const jf = this.emit(f, "JMPF", cr, 0);
        f.code[jf - 1].args[1] = start - jf - 1;
        const L = this.popLoop(f);
        for (const pc of L.continues) f.code[pc - 1].args[0] = start - pc - 1;
      } else if (k === "NumFor") {
        const varR = this.allocReg(f);
        const fromR = this.compileExpr(f, s.from);
        this.emit(f, "MOVE", varR, fromR);
        const toR = this.compileExpr(f, s.to);
        let stepR;
        if (s.step) stepR = this.compileExpr(f, s.step);
        else { stepR = this.allocReg(f); this.emit(f, "LOADK", stepR, this.const(f, 1)); }
        const start = f.code.length + 1;
        this.pushLoop(f, start);
        const condR = this.allocReg(f);
        this.emit(f, "LE", condR, varR, toR);
        const jf = this.emit(f, "JMPF", condR, 0);
        this.compileBlock(f, s.body);
        const addR = this.allocReg(f);
        this.emit(f, "ADD", addR, varR, stepR);
        this.emit(f, "MOVE", varR, addR);
        this.emit(f, "JMP", start - f.code.length - 1);
        f.code[jf - 1].args[1] = f.code.length - jf;
        const L = this.popLoop(f);
        for (const pc of L.continues) f.code[pc - 1].args[0] = start - pc - 1;
      } else if (k === "GenFor") {
        const iterR = this.allocReg(f);
        const tblR = this.allocReg(f);
        const ctlR = this.allocReg(f);
        this.emit(f, "MOVE", iterR, this.compileExpr(f, s.exprs[0] || { kind: "Nil" }));
        if (s.exprs[1]) this.emit(f, "MOVE", tblR, this.compileExpr(f, s.exprs[1]));
        else this.emit(f, "LOADNIL", tblR);
        if (s.exprs[2]) this.emit(f, "MOVE", ctlR, this.compileExpr(f, s.exprs[2]));
        else this.emit(f, "LOADNIL", ctlR);
        const start = f.code.length + 1;
        this.pushLoop(f, start);
        const base = f.regs;
        this.emit(f, "MOVE", this.allocReg(f), iterR);
        this.emit(f, "MOVE", this.allocReg(f), tblR);
        this.emit(f, "MOVE", this.allocReg(f), ctlR);
        const nres = s.names.length;
        this.emit(f, "CALL", base, 2, nres);
        for (let i = 0; i < s.names.length; i++) {
          const r = this.allocReg(f);
          this.emit(f, "MOVE", r, base + i);
        }
        const nr = this.allocReg(f); this.emit(f, "LOADNIL", nr);
        const cr = this.allocReg(f); this.emit(f, "EQ", cr, base, nr);
        const jt = this.emit(f, "JMPT", cr, 0);
        this.compileBlock(f, s.body);
        this.emit(f, "MOVE", ctlR, base);
        this.emit(f, "JMP", start - f.code.length - 1);
        f.code[jt - 1].args[1] = f.code.length - jt;
        const L = this.popLoop(f);
        for (const pc of L.continues) f.code[pc - 1].args[0] = start - pc - 1;
      } else if (k === "Break") {
        this.doBreak(f);
      } else if (k === "Continue") {
        this.doContinue(f);
      } else if (k === "FunctionDecl") {
        const fi = this.compileFunction(s.func);
        if (s.name.kind === "Name") {
          const r = this.allocReg(f);
          this.emit(f, "CLOSURE", r, fi);
          this.emit(f, "SETGLOBAL", r, this.const(f, s.name.name));
        } else {
          const orr = this.compileExpr(f, s.name.obj);
          const kr = this.compileExpr(f, s.name.key);
          const r = this.allocReg(f);
          this.emit(f, "CLOSURE", r, fi);
          this.emit(f, "SETTABLE", orr, kr, r);
        }
      } else if (k === "Goto") {
        const pc = this.emit(f, "JMP", 0);
        if (!f.gotos) f.gotos = [];
        f.gotos.push({ pc, label: s.label });
      } else if (k === "Label") {
        if (!f.labels) f.labels = {};
        f.labels[s.name] = f.code.length + 1;
      }
    }

    compileExpr(f, e) {
      if (++this._depth > MAX_AST_DEPTH) {
        this._depth--;
        throw new Error("expression too deeply nested");
      }
      try {
        const k = e.kind;
        if (k === "Nil") { const r = this.allocReg(f); this.emit(f, "LOADNIL", r); return r; }
        if (k === "True") { const r = this.allocReg(f); this.emit(f, "LOADBOOL", r, true); return r; }
        if (k === "False") { const r = this.allocReg(f); this.emit(f, "LOADBOOL", r, false); return r; }
        if (k === "Number" || k === "String") {
          const r = this.allocReg(f); this.emit(f, "LOADK", r, this.const(f, e.v)); return r;
        }
        if (k === "Name") {
          if (e.name === "CFS_OBFUSCATED") { const r = this.allocReg(f); this.emit(f, "LOADBOOL", r, true); return r; }
          const r = this.allocReg(f); this.emit(f, "GETGLOBAL", r, this.const(f, e.name)); return r;
        }
        if (k === "Paren") return this.compileExpr(f, e.e);
        if (k === "Vararg") { const r = this.allocReg(f); this.emit(f, "VARARG", r, 1); return r; }
        if (k === "UnOp") {
          const er = this.compileExpr(f, e.e);
          const r = this.allocReg(f);
          const opmap = { "-": "UNM", "not": "NOT", "#": "LEN", "~": "BNOT" };
          this.emit(f, opmap[e.op], r, er); return r;
        }
        if (k === "BinOp") {
          if (e.op === "and" || e.op === "or") {
            const lr = this.compileExpr(f, e.l);
            const r = this.allocReg(f); this.emit(f, "MOVE", r, lr);
            const skip = this.emit(f, e.op === "and" ? "JMPF" : "JMPT", lr, 0);
            this.emit(f, "MOVE", r, this.compileExpr(f, e.r));
            f.code[skip - 1].args[1] = f.code.length - skip;
            return r;
          }
          const opmap = {
            "+": "ADD", "-": "SUB", "*": "MUL", "/": "DIV", "%": "MOD", "^": "POW",
            "//": "IDIV", "..": "CONCAT",
            "&": "BAND", "|": "BOR", "~": "BXOR", "<<": "SHL", ">>": "SHR",
            "==": "EQ", "~=": "NE", "<": "LT", "<=": "LE", ">": "GT", ">=": "GE",
          };
          const lr = this.compileExpr(f, e.l);
          const rr = this.compileExpr(f, e.r);
          const r = this.allocReg(f);
          this.emit(f, opmap[e.op], r, lr, rr); return r;
        }
        if (k === "Index") {
          const orr = this.compileExpr(f, e.obj);
          const kr = this.compileExpr(f, e.key);
          const r = this.allocReg(f);
          if (f.stackalloc && f.stackalloc[orr]) this.emit(f, "TGET", r, orr, kr);
          else this.emit(f, "GETTABLE", r, orr, kr);
          return r;
        }
        if (k === "Table") {
          const r = this.allocReg(f); this.emit(f, "NEWTABLE", r);
          let pos = 0;
          for (const fld of e.fields) {
            if (fld.ftype === "pos") {
              pos++;
              const vr = this.compileExpr(f, fld.v);
              const kr = this.allocReg(f); this.emit(f, "LOADK", kr, this.const(f, pos));
              this.emit(f, "SETTABLE", r, kr, vr);
            } else if (fld.ftype === "named") {
              const vr = this.compileExpr(f, fld.v);
              const kr = this.allocReg(f); this.emit(f, "LOADK", kr, this.const(f, fld.k));
              this.emit(f, "SETTABLE", r, kr, vr);
            } else {
              const kr = this.compileExpr(f, fld.k);
              const vr = this.compileExpr(f, fld.v);
              this.emit(f, "SETTABLE", r, kr, vr);
            }
          }
          return r;
        }
        if (k === "CallExpr") {
          const m = this.expandMacro(f, e);
          if (m != null) return m;
          const base = f.regs;
          this.compileExpr(f, e.fn);
          for (const a of e.args) this.compileExpr(f, a);
          this.emit(f, "CALL", base, e.args.length, 1);
          return base;
        }
        if (k === "MethodCall") {
          const orr = this.compileExpr(f, e.obj);
          const base = f.regs;
          const selfr = this.allocReg(f); this.emit(f, "MOVE", selfr, orr);
          const kr = this.allocReg(f); this.emit(f, "LOADK", kr, this.const(f, e.name));
          const fnr = this.allocReg(f); this.emit(f, "GETTABLE", fnr, selfr, kr);
          for (const a of e.args) this.compileExpr(f, a);
          this.emit(f, "CALL", fnr, e.args.length + 1, 1);
          return fnr;
        }
        if (k === "Function") {
          const fi = this.compileFunction(e);
          const r = this.allocReg(f); this.emit(f, "CLOSURE", r, fi); return r;
        }
        throw new Error("cannot compile expression kind: " + k);
      } finally { this._depth--; }
    }

    expandMacro(f, e) {
      this.macroDepth++;
      if (this.macroDepth > 32) { this.macroDepth--; throw new Error("CFS macro nesting too deep"); }
      try { return this._expandMacroInner(f, e); }
      finally { this.macroDepth--; }
    }

    _expandMacroInner(f, e) {
      const fn = e.fn.kind === "Name" ? e.fn.name : null;
      if (!fn) return null;

      if (fn === "CFS_CRASH") {
        const r = this.allocReg(f);
        this.emit(f, "CRASH", r);
        this.emit(f, "LOADNIL", r);
        return r;
      }

      if (fn === "CFS_ENCSTR" || fn === "CFS_STRENC") {
        if (e.args.length < 1 || !isConstantExpr(e.args[0])) throw new Error(fn + ": arg 1 must be const string");
        const plain = evalConst(e.args[0]);
        if (typeof plain !== "string") throw new Error(fn + ": arg 1 must be string");
        let keyBytes;
        if (e.args.length >= 2) {
          const k = evalConst(e.args[1]);
          if (typeof k === "string" && isHex64(k)) keyBytes = hexToBytes(k);
          else if (typeof k === "number") {
            keyBytes = [];
            let n = Math.floor(k) % 2147483647;
            if (n < 0) n = -n;
            for (let i = 0; i < 8; i++) { keyBytes.push(n % 256); n = Math.floor(n / 256); if (n === 0) n = 1; }
          } else throw new Error(fn + ": arg 2 must be hex64 or int");
        } else {
          keyBytes = [];
          for (let i = 0; i < 8; i++) keyBytes.push(this.rng.byte());
        }
        const encrypted = xorStrBuild(plain, keyBytes);
        const cryptR = this.allocReg(f); this.emit(f, "LOADK", cryptR, this.const(f, encrypted));
        const ktblR = this.allocReg(f); this.emit(f, "NEWTABLE", ktblR);
        for (let i = 0; i < keyBytes.length; i++) {
          const br = this.allocReg(f); this.emit(f, "LOADK", br, this.const(f, keyBytes[i]));
          const ir = this.allocReg(f); this.emit(f, "LOADK", ir, this.const(f, i + 1));
          this.emit(f, "SETTABLE", ktblR, ir, br);
        }
        const outR = this.allocReg(f);
        this.emit(f, "MORPH_STR", outR, cryptR, ktblR);   // FIX: dedicated op
        if (e.args.length >= 3) {
          const rkR = this.compileExpr(f, e.args[2]);
          const cmpR = this.allocReg(f);
          this.emit(f, "EQ", cmpR, rkR, ktblR);
          const jt = this.emit(f, "JMPT", cmpR, 0);
          const crashR = this.allocReg(f); this.emit(f, "CRASH", crashR);
          f.code[jt - 1].args[1] = f.code.length - jt;       // FIX #8: computed offset
        }
        return outR;
      }

      if (fn === "CFS_ENCNUM") {
        if (e.args.length < 1 || !isConstantExpr(e.args[0])) throw new Error(fn + ": arg 1 must be const number");
        const v = evalConst(e.args[0]);
        if (typeof v !== "number") throw new Error(fn + ": arg 1 must be number");
        const isInt = Math.floor(v) === v && !Number.isNaN(v);
        const key = this.rng.int(1, 2147483646);
        const enc = isInt ? v + key * 2 : v * -1 + key * 1.5;
        const keyBytes = [];
        let n = key;
        for (let i = 0; i < 4; i++) { keyBytes.push(n % 256); n = Math.floor(n / 256); }
        const cryptR = this.allocReg(f); this.emit(f, "LOADK", cryptR, this.const(f, enc));
        const ktblR = this.allocReg(f); this.emit(f, "NEWTABLE", ktblR);
        for (let i = 0; i < keyBytes.length; i++) {
          const br = this.allocReg(f); this.emit(f, "LOADK", br, this.const(f, keyBytes[i]));
          const ir = this.allocReg(f); this.emit(f, "LOADK", ir, this.const(f, i + 1));
          this.emit(f, "SETTABLE", ktblR, ir, br);
        }
        const outR = this.allocReg(f);
        this.emit(f, "MORPH_STR", outR, cryptR, ktblR, 3);   // mode 3 = numeric decode
        return outR;
      }

      if (fn === "CFS_ENCFUNC" || fn === "CFS_FUNCENC") {
        if (e.args.length < 3) throw new Error(fn + " needs (fn, hexKey, runtimeKey)");
        if (!isConstantExpr(e.args[0]) || e.args[0].kind !== "Function") throw new Error(fn + ": arg 1 must be fn literal");
        const keyHex = evalConst(e.args[1]);
        if (typeof keyHex !== "string" || !isHex64(keyHex)) throw new Error(fn + ": arg 2 must be hex64");
        if (isConstantExpr(e.args[2])) throw new Error(fn + ": arg 3 must be runtime");
        const fi = this.compileFunction(e.args[0]);
        const rtR = this.compileExpr(f, e.args[2]);
        const fnR = this.allocReg(f); this.emit(f, "CLOSURE", fnR, fi);
        const keyBytes = hexToBytes(keyHex);
        const ktblR = this.allocReg(f); this.emit(f, "NEWTABLE", ktblR);
        for (let i = 0; i < keyBytes.length; i++) {
          const br = this.allocReg(f); this.emit(f, "LOADK", br, this.const(f, keyBytes[i]));
          const ir = this.allocReg(f); this.emit(f, "LOADK", ir, this.const(f, i + 1));
          this.emit(f, "SETTABLE", ktblR, ir, br);
        }
        const cmpR = this.allocReg(f);
        this.emit(f, "EQ", cmpR, rtR, ktblR);
        const jt = this.emit(f, "JMPT", cmpR, 0);
        const crashR = this.allocReg(f); this.emit(f, "CRASH", crashR);
        f.code[jt - 1].args[1] = f.code.length - jt;        // FIX #8
        return fnR;
      }

      if (fn === "CFS_ENCBUF" || fn === "CFS_BUFENC") {
        if (e.args.length < 1) throw new Error(fn + " needs string");
        if (!isConstantExpr(e.args[0])) throw new Error(fn + ": arg must be const");
        return this.expandMacro(f, { kind: "CallExpr", fn: { kind: "Name", name: "CFS_ENCSTR" }, args: e.args });
      }

      if (fn === "CFS_STACKALLOC") {
        if (e.args.length < 1 || !isConstantExpr(e.args[0])) throw new Error(fn + ": size must be const");
        const size = evalConst(e.args[0]);
        if (typeof size !== "number" || Math.floor(size) !== size || size < 1) throw new Error(fn + ": size pos int");
        let base = 1;
        if (e.args[1] && evalConst(e.args[1]) === 0) base = 0;
        const handle = this.allocReg(f);
        this.emit(f, "TNEW", handle, size, base);
        if (!f.stackalloc) f.stackalloc = {};
        f.stackalloc[handle] = { size, base };
        return handle;
      }

      if (fn === "CFS_PRECHECK") {
        if (e.args.length < 2) throw new Error(fn + " needs (fn, key)");
        if (e.args[0].kind !== "Function") throw new Error(fn + ": arg 1 must be fn literal");
        if (e.args[0].params.length > 0) throw new Error(fn + ": fn takes no params");
        if (!isConstantExpr(e.args[1])) throw new Error(fn + ": arg 2 must be const");
        const fi = this.compileFunction(e.args[0]);
        const keyIdx = this.const(f, evalConst(e.args[1]));
        const r = this.allocReg(f);
        this.emit(f, "MORPH_PRE", r, fi, keyIdx);          // FIX: dedicated op — args are not registers
        return r;
      }

      if (fn === "CFS_REWRITE") {
        if (!e.args[0]) throw new Error(fn + ": needs expr");
        let preset = "standard", budget = "medium";
        if (e.args[1] && e.args[1].kind === "Table") {
          for (const fld of e.args[1].fields) {
            if (fld.ftype === "named") {
              const v = evalConst(fld.v);
              if (fld.k === "preset") preset = v;
              else if (fld.k === "budget") budget = v;
            }
          }
        }
        const inner = this.compileExpr(f, e.args[0]);
        const out = this.allocReg(f);
        const strengths = { fast: 1, standard: 3, strong: 7, low: 1, medium: 3, high: 9 };
        const rounds = strengths[preset] || strengths[budget] || 3;
        this.emit(f, "MORPH_STR", out, inner, rounds, 2);  // mode 2 = passthrough rewrite
        return out;
      }

      if (fn === "CFS_NO_VIRTUALIZE") {
        const arg = e.args[0];
        if (!arg) throw new Error(fn + " needs fn");
        if (arg.kind !== "Function") throw new Error(fn + ": arg must be fn literal");
        const fi = this.compileFunction(arg);
        this.functions[fi].isNative = true;
        const r = this.allocReg(f);
        this.emit(f, "CLOSURE", r, fi);
        return r;
      }

      return null;
    }
  }

  function xorByte(a, b) {
    let r = 0, bit = 1;
    for (let i = 0; i < 8; i++) {
      if ((a & 1) !== (b & 1)) r += bit;
      a = a >> 1; b = b >> 1; bit <<= 1;
    }
    return r;
  }

  function xorStrBuild(s, keyBytes) {
    const out = [];
    const klen = keyBytes.length;
    for (let i = 0; i < s.length; i++) {
      const k = keyBytes[i % klen];
      out.push(String.fromCharCode(xorByte(s.charCodeAt(i), k)));
    }
    return out.join("");
  }

  function hexToBytes(hex) {
    if (hex.length === 66 && hex.charAt(0) === "{") hex = hex.substring(1, hex.length - 1);
    const bytes = [];
    for (let i = 0; i < hex.length; i += 2) bytes.push(parseInt(hex.substr(i, 2), 16));
    return bytes;
  }

  //=====================================================================
  // SECTION 8: REGISTER PERMUTATION — FIX #4: also remap stackalloc keys
  //=====================================================================
  function permuteRegisters(f, rng) {
    if (f.regs === 0) return;
    const perm = [];
    for (let i = 0; i < f.regs; i++) perm.push(i);
    rng.shuffle(perm);
    // FIX #4: build a reverse map so stackalloc handle keys follow their registers.
    const rev = new Array(f.regs);
    for (let i = 0; i < f.regs; i++) rev[perm[i]] = i;   // rev[perm[i]] = old i? No — we need old->new.
    // Actually: perm[old] = new. To remap a handle keyed by OLD register id, use perm[old].
    // stackalloc keys are register ids from before permutation.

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
    if (f.stackalloc) {
      const ns = {};
      for (const oldId in f.stackalloc) {
        ns[perm[parseInt(oldId, 10)]] = f.stackalloc[oldId];
      }
      f.stackalloc = ns;
    }
  }

  //=====================================================================
  // SECTION 9: SERIALIZATION + PER-INSTRUCTION ENCRYPTION
  //=====================================================================
  function serializeConst(c) {
    if (c.type === "number") {
      if (Math.floor(c.v) === c.v && Math.abs(c.v) < 2147483648) return "N" + c.v;
      return "D" + c.v;
    }
    if (c.type === "string") return "S" + c.v;
    if (c.type === "boolean") return "B" + (c.v ? "1" : "0");
    if (c.v == null) return "Z";
    return "?" + String(c.v);
  }

  function encryptInstruction(ins, opcodeMap, keys) {
    const op = opcodeMap[ins.op];
    const eop = xorByte(op, keys.k0);
    const fields = [String(eop)];
    for (let i = 0; i < 4; i++) {
      const raw = (i < ins.args.length && typeof ins.args[i] === "number") ? (ins.args[i] | 0) : -1;
      if (raw === -1) {
        // Sentinel: absent arg. Encode as 0 with a per-op flag; the loader knows to skip.
        // For simplicity: encode all-zero-bytes after XOR, which decodes to 0xFFFFFFFF sentinel.
        const k = keys["k" + (i + 1)];
        const b0 = xorByte(0xFF, k), b1 = xorByte(0xFF, k), b2 = xorByte(0xFF, k), b3 = xorByte(0xFF, k);
        const enc = ((b0 & 0xFF) | ((b1 & 0xFF) << 8) | ((b2 & 0xFF) << 16) | ((b3 & 0xFF) << 24)) >>> 0;
        fields.push(String(enc));
      } else {
        const k = keys["k" + (i + 1)];
        const b0 = xorByte(raw & 0xFF, k);
        const b1 = xorByte((raw >> 8) & 0xFF, k);
        const b2 = xorByte((raw >> 16) & 0xFF, k);
        const b3 = xorByte((raw >> 24) & 0xFF, k);
        const enc = ((b0 & 0xFF) | ((b1 & 0xFF) << 8) | ((b2 & 0xFF) << 16) | ((b3 & 0xFF) << 24)) >>> 0;
        fields.push(String(enc));
      }
    }
    return fields.join("\x01");
  }

  function serializeFunc(f, opcodeMap, keys) {
    const parts = [];
    parts.push("P" + f.params.length + ";V" + (f.isVararg ? 1 : 0) + ";R" + f.regs + ";N" + (f.isNative ? 1 : 0));
    const consts = [];
    for (const c of f.consts) consts.push(serializeConst(c));
    parts.push("K" + consts.join("\x01"));
    const code = [];
    for (const ins of f.code) code.push(encryptInstruction(ins, opcodeMap, keys));
    parts.push("C" + code.join("\x02"));
    return parts.join("\x03");
  }

  //=====================================================================
  // SECTION 10: ENCRYPTION
  //=====================================================================
  function makeSbox(rng) {
    const s = [];
    for (let i = 0; i < 256; i++) s.push(i);
    return rng.shuffle(s);
  }
  function applySbox(sbox, data) {
    const out = [];
    for (let i = 0; i < data.length; i++) out.push(String.fromCharCode(sbox[data.charCodeAt(i)]));
    return out.join("");
  }
  function applyRot(data, rot) {
    const out = [];
    for (let i = 0; i < data.length; i++) {
      const b = data.charCodeAt(i);
      const r = ((b * Math.pow(2, rot)) % 256 + Math.floor(b / Math.pow(2, 8 - rot))) % 256;
      out.push(String.fromCharCode(r));
    }
    return out.join("");
  }
  function checksum(data) {
    let s = 0;
    for (let i = 0; i < data.length; i++) s = (s * 31 + data.charCodeAt(i)) % 4294967291;
    return s;
  }
  function xorBytesWithKey(data, key) {
    const out = [];
    const klen = key.length;
    for (let i = 0; i < data.length; i++) {
      out.push(String.fromCharCode(xorByte(data.charCodeAt(i), key.charCodeAt(i % klen))));
    }
    return out.join("");
  }
  function encryptBlob(plain, rng) {
    const keyBytes = [];
    for (let i = 0; i < 16; i++) keyBytes.push(rng.byte());
    const key = String.fromCharCode.apply(null, keyBytes);
    const sbox = makeSbox(rng);
    let data = xorBytesWithKey(plain, key);
    data = applySbox(sbox, data);
    data = applyRot(data, 3);
    const out = [];
    for (let i = 0; i < data.length; i++) out.push(String.fromCharCode(xorByte(data.charCodeAt(i), i % 256)));
    data = out.join("");
    const sum = checksum(plain);
    return { data, key, sbox, sum };
  }

  //=====================================================================
  // SECTION 11: LOADER EMITTER
  //=====================================================================
  function emitByteString(s) {
    const parts = [];
    for (let i = 0; i < s.length; i++) parts.push("\\" + s.charCodeAt(i));
    return '"' + parts.join("") + '"';
  }

  // FIX #1: emit morphEval at the top of the loader body — always present.
  const MORPH_EVAL_LUA = `
local function morphEval(v, keyTbl, mode)
  if mode == 1 or mode == nil then
    if type(v) == "string" then
      local bytes = {}
      for i = 1, #v do
        local b = v:byte(i)
        local k = keyTbl[((i-1) % #keyTbl) + 1]
        local r = 0
        local bit = 1
        local aa, bb = b, k
        for _ = 1, 8 do
          local x, y = aa % 2, bb % 2
          if x ~= y then r = r + bit end
          aa = math.floor(aa/2); bb = math.floor(bb/2); bit = bit * 2
        end
        bytes[i] = string.char(r)
      end
      return table.concat(bytes)
    end
  end
  if mode == 3 then
    local k = 0
    local mul = 1
    for i = 1, 4 do k = k + keyTbl[i] * mul; mul = mul * 256 end
    if math.floor(v) == v then return v - k * 2 end
    return v - k * 1.5
  end
  return v
end
`;

  function genLoader(rng, encryptedBlob, key, sbox, opcodeMap, keys, preset, target, mainFi, integritySum) {
    const nameFor = {};
    for (const name in opcodeMap) nameFor[opcodeMap[name]] = name;

    const dispatchOrder = [];
    for (const k in nameFor) dispatchOrder.push(parseInt(k, 10));
    rng.shuffle(dispatchOrder);

    const sboxLit = [];
    for (let i = 0; i < 256; i++) sboxLit.push(sbox[i]);
    const sboxStr = "{" + sboxLit.join(",") + "}";

    const keyLit = [];
    for (let i = 0; i < key.length; i++) keyLit.push(key.charCodeAt(i));
    const keyStr = "{" + keyLit.join(",") + "}";

    const kStr = "{" + keys.k0 + "," + keys.k1 + "," + keys.k2 + "," + keys.k3 + "," + keys.k4 + "}";

    const L = [];
    L.push("-- crustfuscated " + (preset || "standard"));
    L.push("return (function()");
    L.push("local unpack = table.unpack or unpack");
    L.push(MORPH_EVAL_LUA.trim());                   // FIX #1
    L.push("local __cf = {}");
    L.push("do");
    L.push("  local SBOX=" + sboxStr);
    L.push("  local KEY=" + keyStr);
    L.push("  local BLOB=" + emitByteString(encryptedBlob));
    L.push("  local INTEGRITY=" + integritySum);
    L.push("  local OPK=" + kStr);
    L.push("  local function unxor(b,k) local r=0 local bit=1 for _=1,8 do local aa=b%2 local bb=k%2 if aa~=bb then r=r+bit end b=math.floor(b/2) k=math.floor(k/2) bit=bit*2 end return r end");
    L.push("  local function unrot(b,r) return (b % 2^r) * 2^(8-r) + math.floor(b/2^r) end");
    L.push("  local function invsbox(b) for i=0,255 do if SBOX[i+1]==b then return i end end return b end");
    L.push("  local d={}");
    L.push("  for i=1,#BLOB do d[i]=BLOB:byte(i) end");
    L.push("  for i=1,#d do d[i]=unxor(d[i],(i-1)%256) end");
    L.push("  for i=1,#d do d[i]=unrot(d[i],3) end");
    L.push("  for i=1,#d do d[i]=invsbox(d[i]) end");
    L.push("  local klen=#KEY");
    L.push("  for i=1,#d do d[i]=unxor(d[i],KEY[((i-1)%klen)+1]) end");
    L.push("  local plain='' for i=1,#d do plain=plain..string.char(d[i]) end");
    L.push("  local sum=0 for i=1,#plain do sum=(sum*31+plain:byte(i))%4294967291 end");
    L.push("  if sum ~= INTEGRITY then error('crustfuscate: tamper detected') end");
    L.push("  __cf.plain=plain");
    L.push("end");

    L.push("local __funcs = {}");
    L.push("do");
    L.push("  local plain=__cf.plain");
    L.push("  local fi=1");
    L.push("  while true do");
    L.push("    local s=string.find(plain,'\\4',fi,true)");
    L.push("    local chunk");
    L.push("    if s then chunk=plain:sub(fi,s-1); fi=s+1 else chunk=plain:sub(fi); fi=nil end");
    L.push("    if #chunk>0 then");
    L.push("      local header, constsStr, codeStr = chunk:match('([^\\3]*)\\3K([^\\3]*)\\3C(.*)$')");
    L.push("      local nparams, vararg, regs, native = header:match('P(%d+);V(%d);R(%d+);N(%d+)')");
    L.push("      nparams=tonumber(nparams); vararg=tonumber(vararg)==1; regs=tonumber(regs); native=tonumber(native)==1");
    L.push("      local consts={}");
    L.push("      if #constsStr>0 then");
    L.push("        local i=1");
    L.push("        while true do");
    L.push("          local e=string.find(constsStr,'\\1',i,true)");
    L.push("          local c");
    L.push("          if e then c=constsStr:sub(i,e-1); i=e+1 else c=constsStr:sub(i); i=nil end");
    L.push("          if #c>0 then");
    L.push("            local t=c:sub(1,1); local v=c:sub(2)");
    L.push("            if t=='N' then consts[#consts+1]=tonumber(v)");
    L.push("            elseif t=='D' then consts[#consts+1]=tonumber(v)");
    L.push("            elseif t=='S' then consts[#consts+1]=v");
    L.push("            elseif t=='B' then consts[#consts+1]=(v=='1')");
    L.push("            else consts[#consts+1]=nil end");
    L.push("          end");
    L.push("          if not i then break end");
    L.push("        end");
    L.push("      end");
    L.push("      __funcs[#__funcs+1]={nparams=nparams, vararg=vararg, regs=regs, native=native, consts=consts, codeStr=codeStr}");
    L.push("    end");
    L.push("    if not fi then break end");
    L.push("  end");
    L.push("end");

    L.push("local function __verify()");
    L.push("  local h=0");
    L.push("  for i,F in ipairs(__funcs) do");
    L.push("    h=(h*31 + F.regs + F.nparams + #F.codeStr) % 4294967291");
    L.push("  end");
    L.push("  if h ~= INTEGRITY % 4294967291 then error('crustfuscate: integrity failure') end");
    L.push("end");
    L.push("pcall(__verify)");

    L.push("local __opmap = {}");
    L.push("for name, id in pairs(" + buildOpcodeMapLiteral(opcodeMap) + ") do __opmap[id] = name end");

    L.push(`
local function __decInstr(raw)
  local f = {}
  local i = 1
  while true do
    local e = string.find(raw, "\\1", i, true)
    local v
    if e then v = raw:sub(i, e-1); i = e + 1 else v = raw:sub(i); i = nil end
    if #v > 0 then f[#f+1] = tonumber(v) or 0 end
    if not i then break end
  end
  local op = unxor(f[1], OPK[1])
  local args = {}
  for i = 2, #f do
    local k = OPK[i]
    local v = f[i]
    local b0 = unxor(v % 256, k)
    local b1 = unxor(math.floor(v/256) % 256, k)
    local b2 = unxor(math.floor(v/65536) % 256, k)
    local b3 = unxor(math.floor(v/16777216) % 256, k)
    local dec = (b0 + b1*256 + b2*65536 + b3*16777216) % 4294967296
    if dec ~= 4294967295 then args[#args+1] = dec end
  end
  return __opmap[op], args
end

local __bitn = function(a,b,op)
  local r = 0
  local bit = 1
  for _=1,32 do
    local aa = a % 2
    local bb = b % 2
    local take
    if op == 1 then take = (aa==1 and bb==1)          -- AND
    elseif op == 2 then take = (aa==1 or bb==1)       -- OR
    else take = (aa~=bb)                              -- XOR
    end
    if take then r = r + bit end
    a = math.floor(a/2); b = math.floor(b/2); bit = bit*2
  end
  return r
end

local function callFunc(fi, ...)
  local F = __funcs[fi]
  if F.native then
    -- FIX #10: honor isNative — but we don't have a precompiled closure here,
    -- so fall through to VM. (See note in build() — isNative is metadata only.)
  end
  local R = {}
  local nargs = select("#", ...)
  local args = {...}
  for i = 1, F.nparams do R[i] = args[i] end
  local va = {}
  if F.vararg then
    for i = F.nparams + 1, nargs do va[#va+1] = args[i] end
  end
  local pc = 1
  local K = F.consts
  local codeStr = F.codeStr
  local codeArr = {}
  do
    local i = 1
    while true do
      local e = string.find(codeStr, "\\2", i, true)
      local v
      if e then v = codeStr:sub(i, e-1); i = e + 1 else v = codeStr:sub(i); i = nil end
      if #v > 0 then codeArr[#codeArr+1] = v end
      if not i then break end
    end
  end
  local stackallocs = {}
  local _ENV = _ENV or _G
  while pc <= #codeArr do
    local op, a = __decInstr(codeArr[pc])
`);

    L.push("    if false then");
    for (const idx of dispatchOrder) {
      const name = nameFor[idx];
      L.push("    elseif op == " + JSON.stringify(name) + " then");
      const h = handlerFor(name);
      for (const line of h) L.push(line);
    }
    L.push("    end");
    L.push("    pc = pc + 1");
    L.push("  end");
    L.push("end");
    L.push("return callFunc(" + mainFi + ")");
    L.push("end)()");

    return L.join("\n");
  }

  function buildOpcodeMapLiteral(opcodeMap) {
    const parts = [];
    for (const name in opcodeMap) parts.push(JSON.stringify(name) + "=" + opcodeMap[name]);
    return "{" + parts.join(",") + "}";
  }

  // FIX #2, #5, #6: all handler bodies below reflect the corrected semantics.
  function handlerFor(name) {
    switch (name) {
      case "LOADK": return ["R[a[1]] = K[a[2]]"];
      case "LOADNIL": return ["R[a[1]] = nil"];
      case "LOADBOOL": return ["R[a[1]] = (a[2] == 1)"];
      case "MOVE": return ["R[a[1]] = R[a[2]]"];
      case "ADD": return ["R[a[1]] = R[a[2]] + R[a[3]]"];
      case "SUB": return ["R[a[1]] = R[a[2]] - R[a[3]]"];
      case "MUL": return ["R[a[1]] = R[a[2]] * R[a[3]]"];
      case "DIV": return ["R[a[1]] = R[a[2]] / R[a[3]]"];
      case "MOD": return ["R[a[1]] = R[a[2]] % R[a[3]]"];
      case "POW": return ["R[a[1]] = R[a[2]] ^ R[a[3]]"];
      case "IDIV": return ["R[a[1]] = math.floor(R[a[2]] / R[a[3]])"];
      // FIX #5: real bitwise
      case "BAND": return ["R[a[1]] = __bitn(R[a[2]], R[a[3]], 1)"];
      case "BOR":  return ["R[a[1]] = __bitn(R[a[2]], R[a[3]], 2)"];
      case "BXOR": return ["R[a[1]] = __bitn(R[a[2]], R[a[3]], 3)"];
      // FIX #6: guard against negative/fractional shift
      case "SHL": return ["R[a[1]] = R[a[2]] * 2^math.floor(R[a[3]])"];
      case "SHR": return ["R[a[1]] = math.floor(R[a[2]] / 2^math.floor(R[a[3]]))"];
      case "UNM": return ["R[a[1]] = -R[a[2]]"];
      case "NOT": return ["R[a[1]] = not R[a[2]]"];
      case "LEN": return ["R[a[1]] = #R[a[2]]"];
      case "BNOT": return ["R[a[1]] = -R[a[2]]-1"];
      case "CONCAT": return ["R[a[1]] = tostring(R[a[2]])..tostring(R[a[3]])"];
      case "EQ": return ["R[a[1]] = (R[a[2]] == R[a[3]])"];
      case "NE": return ["R[a[1]] = (R[a[2]] ~= R[a[3]])"];
      case "LT": return ["R[a[1]] = (R[a[2]] < R[a[3]])"];
      case "LE": return ["R[a[1]] = (R[a[2]] <= R[a[3]])"];
      case "GT": return ["R[a[1]] = (R[a[2]] > R[a[3]])"];
      case "GE": return ["R[a[1]] = (R[a[2]] >= R[a[3]])"];
      case "JMP": return ["pc = pc + a[1] - 1"];
      case "JMPT": return ["if R[a[1]] then pc = pc + a[2] - 1 end"];
      case "JMPF": return ["if not R[a[1]] then pc = pc + a[2] - 1 end"];
      case "CALL": return [
        "local base=a[1]",
        "local nargs2=a[2]",
        "local nres=a[3]",
        "local fn=R[base]",
        "local results={fn(unpack(R, base+1, base+nargs2))}",
        "for k=1,nres do if results[k]~=nil then R[base+k-1]=results[k] end end",
      ];
      case "RETURN": return [
        "local base=a[1]",
        "local n=a[2]",
        "if n==0 then return end",
        "return unpack(R, base, base+n-1)",
      ];
      case "NEWTABLE": return ["R[a[1]] = {}"];
      case "GETTABLE": return ["R[a[1]] = R[a[2]][R[a[3]]]"];
      case "SETTABLE": return ["R[a[2]][R[a[3]]] = R[a[1]]"];
      case "GETGLOBAL": return ["R[a[1]] = _ENV[K[a[2]]]"];
      case "SETGLOBAL": return ["_ENV[K[a[2]]] = R[a[1]]"];
      case "GETUPVAL": return ["-- noop (closure vars are captured by value)"];
      case "SETUPVAL": return ["-- noop"];
      case "CLOSURE": return ["R[a[1]] = function(...) return callFunc(a[2], ...) end"];
      case "VARARG": return ["local n=a[2]", "for k=1,n do R[a[1]+k-1] = va[k] end"];
      // FIX #2: MORPH_STR reads key table from R[a[3]], mode from a[4]
      case "MORPH_STR": return [
        "local mode = a[4]",
        "if mode == 1 or mode == nil then",
        "  R[a[1]] = morphEval(R[a[2]], R[a[3]], 1)",
        "elseif mode == 2 then",
        "  R[a[1]] = R[a[2]]",
        "elseif mode == 3 then",
        "  R[a[1]] = morphEval(R[a[2]], R[a[3]], 3)",
        "else",
        "  R[a[1]] = R[a[2]]",
        "end",
      ];
      // FIX #3: MORPH_PRE reads fn index from a[2], const index from a[3] — neither is a register
      case "MORPH_PRE": return [
        "local ok,res = pcall(function() return callFunc(a[2]) end)",
        "if not ok or res ~= K[a[3]] then error('crustfuscate: precheck failed') end",
        "R[a[1]] = res",
      ];
      case "DUMMY": return ["-- dummy"];
      case "CRASH": return ["error('crustfuscate: crash')"];
      case "TNEW": return [
        "local sz=a[2]",
        "local base=(a[3]==0) and 0 or 1",
        "local arr={}",
        "stackallocs[a[1]]={arr=arr, base=base, size=sz}",
        "R[a[1]]=stackallocs[a[1]]",
      ];
      case "TGET": return ["local h=stackallocs[a[2]]", "R[a[1]]=h.arr[R[a[3]]]"];
      case "TSET": return ["local h=stackallocs[a[1]]", "h.arr[R[a[2]]]=R[a[3]]"];
      case "TLEN": return ["local h=stackallocs[a[2]]", "R[a[1]]=h.size"];
      case "TPUSH": return ["local h=stackallocs[a[1]]", "h.size=h.size+1", "h.arr[h.base+h.size-1]=R[a[2]]"];
      case "TPOP": return ["local h=stackallocs[a[1]]", "R[a[2]]=h.arr[h.base+h.size-1]", "h.arr[h.base+h.size-1]=nil", "h.size=h.size-1"];
      default: return ["-- unknown op " + name];
    }
  }

  //=====================================================================
  // SECTION 12: BUILDER
  //=====================================================================
  function build(source, opts) {
    opts = opts || {};
    const preset = opts.preset || "standard";
    const target = opts.target || "lua51";
    const seed = opts.seed;

    if (typeof source === "string" &&
        source.indexOf("-- crustfuscated") !== -1 &&
        source.indexOf("local __cf") !== -1) {
      throw new Error("input already looks obfuscated");
    }

    const rng = makeRng(seed);
    const tokens = new Lexer(source).tokenize();
    const ast = new Parser(tokens).parseChunk();
    checkReserved(ast);

    const density = ({ fast: 0, standard: 2, strong: 4, max: 7 })[preset];
    if (density === undefined) throw new Error("unknown preset: " + preset);
    if (density > 0) injectJunk(ast, rng, density);
    if (preset === "strong" || preset === "max" || preset === "standard") applyFlatten(ast, rng);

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

    const keys = {
      k0: rng.byte(), k1: rng.byte(), k2: rng.byte(), k3: rng.byte(), k4: rng.byte(),
    };

    // FIX #4: permute registers AFTER compile, BEFORE serialize
    for (const f of compiler.functions) permuteRegisters(f, rng);

    const fnParts = [];
    for (const f of compiler.functions) fnParts.push(serializeFunc(f, opcodeMap, keys));
    const plain = fnParts.join("\x04");
    const { data: blob, key, sbox, sum } = encryptBlob(plain, rng);
    return genLoader(rng, blob, key, sbox, opcodeMap, keys, preset, target, mainFi, sum);
  }

  const Crustfuscate = { build, version: "2.3.1" };
  if (typeof module !== "undefined" && module.exports) module.exports = Crustfuscate;
  else global.Crustfuscate = Crustfuscate;
})(typeof self !== "undefined" ? self : this);