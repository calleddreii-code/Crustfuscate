(function (root, factory) {
  const api = factory(typeof module !== "undefined" && module.exports ? {  } : {  });
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else {
    root.CrustfuscateFeatures = root.CrustfuscateFeatures || {};
    root.CrustfuscateFeatures.lexer = api;
  }
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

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
  const OP1 = new Set("+-*/%^#<>=(){}[];:,.&|~?!");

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

    readInterpolatedString() {
      const startLine = this.line;
      this.advance();
      const parts = [];
      let text = "";
      const flushText = () => {
        if (text) parts.push({ type: "text", value: text });
        text = "";
      };
      while (this.pos < this.len) {
        const c = this.peek();
        if (c === "`") {
          this.advance();
          flushText();
          this.add("interp", parts, startLine);
          return;
        }
        if (c === "\\") {
          this.advance();
          const escaped = this.peek();
          const escapes = { n: "\n", r: "\r", t: "\t", "`": "`", "\\": "\\" };
          text += Object.prototype.hasOwnProperty.call(escapes, escaped) ? escapes[escaped] : escaped;
          this.advance();
          continue;
        }
        if (c === "{" && this.peek(1) === "{") {
          text += "{";
          this.advance(2);
          continue;
        }
        if (c === "}" && this.peek(1) === "}") {
          text += "}";
          this.advance(2);
          continue;
        }
        if (c === "{") {
          flushText();
          this.advance();
          const expression = this.readInterpolationExpression(startLine);
          parts.push({ type: "expr", tokens: new Lexer(expression).tokenize() });
          continue;
        }
        text += c;
        this.advance();
      }
      throw new Error("unterminated interpolated string at line " + startLine);
    }

    readInterpolationExpression(startLine) {
      const start = this.pos;
      let depth = 0;
      let quote = "";
      let escaped = false;
      while (this.pos < this.len) {
        const c = this.peek();
        if (quote) {
          if (escaped) escaped = false;
          else if (c === "\\") escaped = true;
          else if (c === quote) quote = "";
          this.advance();
          continue;
        }
        if (c === "'" || c === "\"" || c === "`") {
          quote = c;
          this.advance();
          continue;
        }
        if (c === "-" && this.peek(1) === "-") {
          while (this.pos < this.len && this.peek() !== "\n") this.advance();
          continue;
        }
        if (c === "{") depth++;
        else if (c === "}") {
          if (depth === 0) {
            const expression = this.src.substring(start, this.pos).trim();
            this.advance();
            if (!expression) throw new Error("empty interpolation at line " + startLine);
            return expression;
          }
          depth--;
        }
        this.advance();
      }
      throw new Error("unterminated interpolation at line " + startLine);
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
        if (c === "`") { this.readInterpolatedString(); continue; }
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
  // 
  return { Lexer };
});