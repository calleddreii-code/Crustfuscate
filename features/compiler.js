(function (root, factory) {
  const api = factory(typeof module !== "undefined" && module.exports ? { macros: require('./macros.js') } : { macros: root.CrustfuscateFeatures.macros });
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else {
    root.CrustfuscateFeatures = root.CrustfuscateFeatures || {};
    root.CrustfuscateFeatures.compiler = api;
  }
})(typeof self !== "undefined" ? self : this, function (deps) {
  "use strict";
  const { isConstantExpr, evalConst, isHex64, MAX_AST_DEPTH } = deps.macros;
  // SECTION 7: COMPILER
  //=====================================================================
  // FIX #3: split MORPH into MORPH_STR (str XOR / rewrite passthrough / numeric decode)
  // and MORPH_PRE (precheck). They have different register-vs-constant semantics.
  const ISA = [
    "LOADK","LOADNIL","LOADBOOL","MOVE",
    "ADD","SUB","MUL","DIV","MOD","POW","IDIV",
    "BAND","BOR","BXOR","SHL","SHR",
    "UNM","NOT","LEN","BNOT","CONCAT","TOSTRING",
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
    CONCAT: [true, true, true], TOSTRING: [true, true],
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

    newFunc(params, isVararg, parent) {
      const f = { params: params || [], isVararg: !!isVararg, regs: 0,
        consts: [], constMap: {}, code: [], isNative: false, nparams: (params || []).length,
        stackalloc: null, scopes: [], parent: parent || null, upvalues: [],
        upvalueMap: new Map(), children: [] };
      if (parent) parent.children.push(f);
      this.functions.push(f);
      return f;
    }

    allocReg(f) { f.regs++; return f.regs - 1; }
    bindLocal(f, name, register) {
      if (f.scopes.length === 0) f.scopes.push(new Map());
      f.scopes[f.scopes.length - 1].set(name, register);
    }
    findLocal(f, name) {
      for (let i = f.scopes.length - 1; i >= 0; i--) {
        if (f.scopes[i].has(name)) return f.scopes[i].get(name);
      }
      return null;
    }
    resolveName(f, name) {
      const local = this.findLocal(f, name);
      if (local !== null) return { kind: "local", index: local };
      if (!f.parent) return null;
      const parentBinding = this.resolveName(f.parent, name);
      if (!parentBinding) return null;
      const key = parentBinding.kind + ":" + parentBinding.index;
      let index = f.upvalueMap.get(key);
      if (index === undefined) {
        index = f.upvalues.length;
        f.upvalueMap.set(key, index);
        f.upvalues.push({
          instack: parentBinding.kind === "local",
          index: parentBinding.index,
        });
      }
      return { kind: "upvalue", index };
    }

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

    compileFunction(ast, parent) {
      if (ast.kind === "Chunk") {
        const functionIndex = this.functions.length;
        const f = this.newFunc([], false, parent);
        f.regs = 0;
        this.compileBlock(f, ast.body);
        if (f.code.length === 0 || f.code[f.code.length - 1].op !== "RETURN") {
          this.emit(f, "RETURN", 0, 0);
        }
        return functionIndex;
      }
      const functionIndex = this.functions.length;
      const f = this.newFunc(ast.params, ast.isVararg, parent);
      f.regs = ast.params.length;
      f.scopes.push(new Map());
      for (let i = 0; i < ast.params.length; i++) this.bindLocal(f, ast.params[i], i);
      this.compileBlock(f, ast.body);
      if (f.code.length === 0 || f.code[f.code.length - 1].op !== "RETURN") {
        this.emit(f, "RETURN", 0, 0);
      }
      return functionIndex;
    }

    compileBlock(f, body, createScope) {
      if (createScope !== false) f.scopes.push(new Map());
      try {
        for (const s of body) this.compileStmt(f, s);
      } finally {
        if (createScope !== false) f.scopes.pop();
      }
    }

    pushLoop(f, startPC) {
      if (!f.loopStack) f.loopStack = [];
      f.loopStack.push({ start: startPC, breaks: [], continues: [] });
    }
    popLoop(f) {
      const L = f.loopStack.pop();
      for (const pc of L.breaks) this.patchJump(f, pc, f.code.length + 1);
      return L;
    }
    patchJump(f, pc, target) {
      const instruction = f.code[pc - 1];
      instruction.args[instruction.op === "JMP" ? 0 : 1] = target - pc;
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
      if (k === "TypeAlias") {
        return;
      } else if (k === "Local") {
        const exprs = s.exprs || [];
        const last = exprs[exprs.length - 1];
        const expands = !!last && (last.kind === "CallExpr" || last.kind === "MethodCall" || last.kind === "Vararg");
        const fixedExprs = expands ? exprs.slice(0, -1) : exprs;
        const values = fixedExprs.map(expr => this.compileExpr(f, expr));
        if (expands) {
          const wanted = Math.max(0, s.names.length - values.length);
          const tailBase = this.compileExprFixed(f, last, wanted);
          for (let i = 0; i < wanted; i++) values.push(tailBase + i);
        }
        for (let i = 0; i < s.names.length; i++) {
          const r = this.allocReg(f);
          if (values[i] !== undefined) this.emit(f, "MOVE", r, values[i]);
          else this.emit(f, "LOADNIL", r);
          this.bindLocal(f, s.names[i], r);
        }
      } else if (k === "LocalFunction") {
        const r = this.allocReg(f);
        this.bindLocal(f, s.name, r);
        this.emit(f, "CLOSURE", r, this.compileFunction(s.func, f));
      } else if (k === "Assign") {
        for (let i = 0; i < s.targets.length; i++) {
          const tgt = s.targets[i];
          const er = this.compileExpr(f, s.exprs[i] || { kind: "Nil" });
          if (tgt.kind === "Name") {
            const binding = this.resolveName(f, tgt.name);
            if (binding && binding.kind === "local") this.emit(f, "MOVE", binding.index, er);
            else if (binding) this.emit(f, "SETUPVAL", er, binding.index);
            else this.emit(f, "SETGLOBAL", er, this.const(f, tgt.name));
          } else {
            const orr = this.compileExpr(f, tgt.obj);
            const kr = this.compileExpr(f, tgt.key);
            if (f.stackalloc && f.stackalloc[orr]) this.emit(f, "TSET", orr, kr, er);
            else             this.emit(f, "SETTABLE", er, orr, kr);
          }
        }
      } else if (k === "ExprStat") {
        this.compileExpr(f, s.expr);
      } else if (k === "Do") {
        this.compileBlock(f, s.body);
      } else if (k === "Return") {
        if (s.exprs.length === 0) this.emit(f, "RETURN", 0, 0);
        else {
          // Evaluate expressions left-to-right, then stage their values in a
          // contiguous register window. Expression compilation may allocate
          // arbitrary temporary registers, so the result registers are not
          // necessarily adjacent.
          const last = s.exprs[s.exprs.length - 1];
          const expands = last && (last.kind === "CallExpr" || last.kind === "MethodCall" || last.kind === "Vararg");
          const fixedExprs = expands ? s.exprs.slice(0, -1) : s.exprs;
          const fixedValues = fixedExprs.map(expr => this.compileExpr(f, expr));
          const tailValue = expands ? this.compileExprMulti(f, last) : null;
          const base = f.regs;
          for (const value of fixedValues) this.emit(f, "MOVE", this.allocReg(f), value);
          if (expands) this.emit(f, "MOVE", this.allocReg(f), tailValue);
          this.emit(f, "RETURN", base, expands ? -(fixedValues.length + 1) : fixedValues.length);
        }
      } else if (k === "If") {
        const endJumps = [];
        for (let i = 0; i < s.clauses.length; i++) {
          const c = s.clauses[i];
          const condr = this.compileExpr(f, c.cond);
          const jf = this.emit(f, "JMPF", condr, 0);
          this.compileBlock(f, c.body);
          if (i < s.clauses.length - 1 || s.orelse) endJumps.push(this.emit(f, "JMP", 0));
          this.patchJump(f, jf, f.code.length + 1);
        }
        if (s.orelse) this.compileBlock(f, s.orelse);
        for (const j of endJumps) this.patchJump(f, j, f.code.length + 1);
      } else if (k === "While") {
        const start = f.code.length + 1;
        this.pushLoop(f, start);
        const cr = this.compileExpr(f, s.cond);
        const jf = this.emit(f, "JMPF", cr, 0);
        this.compileBlock(f, s.body);
        const back = this.emit(f, "JMP", 0);
        this.patchJump(f, back, start);
        this.patchJump(f, jf, f.code.length + 1);
        const L = this.popLoop(f);
        for (const pc of L.continues) this.patchJump(f, pc, start);
      } else if (k === "Repeat") {
        const start = f.code.length + 1;
        this.pushLoop(f, start);
        f.scopes.push(new Map());
        this.compileBlock(f, s.body, false);
        const cr = this.compileExpr(f, s.cond);
        const jf = this.emit(f, "JMPF", cr, 0);
        this.patchJump(f, jf, start);
        const L = this.popLoop(f);
        for (const pc of L.continues) this.patchJump(f, pc, start);
        f.scopes.pop();
      } else if (k === "NumFor") {
        const varR = this.allocReg(f);
        const fromR = this.compileExpr(f, s.from);
        this.emit(f, "MOVE", varR, fromR);
        const toR = this.compileExpr(f, s.to);
        let stepR;
        if (s.step) stepR = this.compileExpr(f, s.step);
        else { stepR = this.allocReg(f); this.emit(f, "LOADK", stepR, this.const(f, 1)); }
        f.scopes.push(new Map());
        this.bindLocal(f, s.var, varR);
        const start = f.code.length + 1;
        this.pushLoop(f, start);
        // Lua numeric-for semantics depend on the sign of the step:
        // positive steps use index <= limit; zero/negative use index >= limit.
        const zeroR = this.allocReg(f);
        this.emit(f, "LOADK", zeroR, this.const(f, 0));
        const positiveR = this.allocReg(f);
        this.emit(f, "GT", positiveR, stepR, zeroR);
        const negativePath = this.emit(f, "JMPF", positiveR, 0);
        const positiveCond = this.allocReg(f);
        this.emit(f, "LE", positiveCond, varR, toR);
        const positiveExit = this.emit(f, "JMPF", positiveCond, 0);
        const enterBody = this.emit(f, "JMP", 0);
        this.patchJump(f, negativePath, f.code.length + 1);
        const negativeCond = this.allocReg(f);
        this.emit(f, "GE", negativeCond, varR, toR);
        const negativeExit = this.emit(f, "JMPF", negativeCond, 0);
        const bodyStart = f.code.length + 1;
        this.patchJump(f, enterBody, bodyStart);
        this.compileBlock(f, s.body);
        const addR = this.allocReg(f);
        this.emit(f, "ADD", addR, varR, stepR);
        this.emit(f, "MOVE", varR, addR);
        const back = this.emit(f, "JMP", 0);
        this.patchJump(f, back, start);
        const loopEnd = f.code.length + 1;
        this.patchJump(f, positiveExit, loopEnd);
        this.patchJump(f, negativeExit, loopEnd);
        const L = this.popLoop(f);
        for (const pc of L.continues) this.patchJump(f, pc, start);
        f.scopes.pop();
      } else if (k === "GenFor") {
        const iterR = this.allocReg(f);
        const tblR = this.allocReg(f);
        const ctlR = this.allocReg(f);
        this.emit(f, "MOVE", iterR, this.compileExpr(f, s.exprs[0] || { kind: "Nil" }));
        if (s.exprs[1]) this.emit(f, "MOVE", tblR, this.compileExpr(f, s.exprs[1]));
        else this.emit(f, "LOADNIL", tblR);
        if (s.exprs[2]) this.emit(f, "MOVE", ctlR, this.compileExpr(f, s.exprs[2]));
        else this.emit(f, "LOADNIL", ctlR);
        f.scopes.push(new Map());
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
          this.bindLocal(f, s.names[i], r);
        }
        const nr = this.allocReg(f); this.emit(f, "LOADNIL", nr);
        const cr = this.allocReg(f); this.emit(f, "EQ", cr, base, nr);
        const jt = this.emit(f, "JMPT", cr, 0);
        this.compileBlock(f, s.body);
        this.emit(f, "MOVE", ctlR, base);
        const back = this.emit(f, "JMP", 0);
        this.patchJump(f, back, start);
        this.patchJump(f, jt, f.code.length + 1);
        const L = this.popLoop(f);
        for (const pc of L.continues) this.patchJump(f, pc, start);
        f.scopes.pop();
      } else if (k === "Break") {
        this.doBreak(f);
      } else if (k === "Continue") {
        this.doContinue(f);
      } else if (k === "FunctionDecl") {
        const fi = this.compileFunction(s.func, f);
        if (s.name.kind === "Name") {
          const r = this.allocReg(f);
          this.emit(f, "CLOSURE", r, fi);
          this.emit(f, "SETGLOBAL", r, this.const(f, s.name.name));
        } else {
          const orr = this.compileExpr(f, s.name.obj);
          const kr = this.compileExpr(f, s.name.key);
          const r = this.allocReg(f);
          this.emit(f, "CLOSURE", r, fi);
          this.emit(f, "SETTABLE", r, orr, kr);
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

    compileExprFixed(f, e, count) {
      if (e.kind === "Vararg") {
        if (!f.isVararg) throw new Error("cannot use ... outside a vararg function");
        const r = this.allocReg(f);
        while (f.regs < r + count) this.allocReg(f);
        this.emit(f, "VARARG", r, count);
        return r;
      }
      if (e.kind === "CallExpr" || e.kind === "MethodCall") {
        return this.compileCallExpression(f, e, false, count);
      }
      return this.compileExpr(f, e);
    }

    compileExprMulti(f, e) {
      if (e.kind === "Vararg") {
        if (!f.isVararg) throw new Error("cannot use ... outside a vararg function");
        const r = this.allocReg(f);
        this.emit(f, "VARARG", r, -1);
        return r;
      }
      if (e.kind === "CallExpr" || e.kind === "MethodCall") {
        return this.compileCallExpression(f, e, true);
      }
      return this.compileExpr(f, e);
    }

    compileCallExpression(f, e, wantMulti, fixedResultCount) {
      const isMethod = e.kind === "MethodCall";
      let fn;
      let args;
      if (isMethod) {
        const object = this.compileExpr(f, e.obj);
        const key = this.allocReg(f);
        this.emit(f, "LOADK", key, this.const(f, e.name));
        fn = this.allocReg(f);
        this.emit(f, "GETTABLE", fn, object, key);
        args = [ { __register: object }, ...e.args ];
      } else {
        const macro = this.expandMacro(f, e);
        if (macro != null) {
          if (wantMulti) throw new Error("macro calls cannot be expanded as multiple return values");
          return macro;
        }
        fn = this.compileExpr(f, e.fn);
        args = e.args;
      }
      const last = args[args.length - 1];
      const expands = !!last && (last.kind === "CallExpr" || last.kind === "MethodCall" || last.kind === "Vararg");
      const fixedArgs = expands ? args.slice(0, -1) : args;
      const values = fixedArgs.map(arg => arg && arg.__register !== undefined ? arg.__register : this.compileExpr(f, arg));
      const tail = expands ? this.compileExprMulti(f, last) : null;
      const base = f.regs;
      this.emit(f, "MOVE", this.allocReg(f), fn);
      for (const value of values) this.emit(f, "MOVE", this.allocReg(f), value);
      if (expands) this.emit(f, "MOVE", this.allocReg(f), tail);
      const resultCount = wantMulti ? -1 : (fixedResultCount === undefined ? 1 : fixedResultCount);
      if (resultCount > 1) while (f.regs < base + resultCount) this.allocReg(f);
      this.emit(f, "CALL", base, expands ? -(values.length + 1) : values.length, resultCount);
      return base;
    }

    compileExpr(f, e) {
      if (++this._depth > MAX_AST_DEPTH) {
        this._depth--;
        throw new Error("expression too deeply nested");
      }
      try {
        const k = e.kind;
        if (k === "Nil") { const r = this.allocReg(f); this.emit(f, "LOADNIL", r); return r; }
        if (k === "True") { const r = this.allocReg(f); this.emit(f, "LOADBOOL", r, 1); return r; }
        if (k === "False") { const r = this.allocReg(f); this.emit(f, "LOADBOOL", r, 0); return r; }
        if (k === "Number" || k === "String") {
          const r = this.allocReg(f); this.emit(f, "LOADK", r, this.const(f, e.v)); return r;
        }
        if (k === "InterpolatedString") {
          if (e.parts.length === 0) {
            const r = this.allocReg(f);
            this.emit(f, "LOADK", r, this.const(f, ""));
            return r;
          }
          let result = this.compileExpr(f, e.parts[0]);
          let converted = this.allocReg(f);
          this.emit(f, "TOSTRING", converted, result);
          result = converted;
          for (let i = 1; i < e.parts.length; i++) {
            const next = this.compileExpr(f, e.parts[i]);
            const stringValue = this.allocReg(f);
            this.emit(f, "TOSTRING", stringValue, next);
            const combined = this.allocReg(f);
            this.emit(f, "CONCAT", combined, result, stringValue);
            result = combined;
          }
          return result;
        }
        if (k === "Name") {
          if (e.name === "CFS_OBFUSCATED") { const r = this.allocReg(f); this.emit(f, "LOADBOOL", r, 1); return r; }
          const binding = this.resolveName(f, e.name);
          if (binding && binding.kind === "local") {
            const r = this.allocReg(f);
            this.emit(f, "MOVE", r, binding.index);
            return r;
          }
          if (binding) {
            const r = this.allocReg(f);
            this.emit(f, "GETUPVAL", r, binding.index);
            return r;
          }
          const r = this.allocReg(f); this.emit(f, "GETGLOBAL", r, this.const(f, e.name)); return r;
        }
        if (k === "Paren") return this.compileExpr(f, e.e);
        if (k === "Cast") return this.compileExpr(f, e.expr);
        if (k === "IfExpr") {
          const result = this.allocReg(f);
          const endJumps = [];
          for (const clause of e.clauses) {
            const condition = this.compileExpr(f, clause.cond);
            const skip = this.emit(f, "JMPF", condition, 0);
            const value = this.compileExpr(f, clause.value);
            this.emit(f, "MOVE", result, value);
            endJumps.push(this.emit(f, "JMP", 0));
            this.patchJump(f, skip, f.code.length + 1);
          }
          const otherwise = this.compileExpr(f, e.elseValue);
          this.emit(f, "MOVE", result, otherwise);
          for (const jump of endJumps) this.patchJump(f, jump, f.code.length + 1);
          return result;
        }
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
            this.patchJump(f, skip, f.code.length + 1);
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
              this.emit(f, "SETTABLE", vr, r, kr);
            } else if (fld.ftype === "named") {
              const vr = this.compileExpr(f, fld.v);
              const kr = this.allocReg(f); this.emit(f, "LOADK", kr, this.const(f, fld.k));
              this.emit(f, "SETTABLE", vr, r, kr);
            } else {
              const kr = this.compileExpr(f, fld.k);
              const vr = this.compileExpr(f, fld.v);
              this.emit(f, "SETTABLE", vr, r, kr);
            }
          }
          return r;
        }
        if (k === "CallExpr") {
          return this.compileCallExpression(f, e, false);
        }
        if (k === "MethodCall") {
          return this.compileCallExpression(f, e, false);
        }
        if (k === "Function") {
          const fi = this.compileFunction(e, f);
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
          this.emit(f, "SETTABLE", br, ktblR, ir);
        }
        const outR = this.allocReg(f);
        this.emit(f, "MORPH_STR", outR, cryptR, ktblR);   // FIX: dedicated op
        if (e.args.length >= 3) {
          const rkR = this.compileExpr(f, e.args[2]);
          const cmpR = this.allocReg(f);
          this.emit(f, "EQ", cmpR, rkR, ktblR);
          const jt = this.emit(f, "JMPT", cmpR, 0);
          const crashR = this.allocReg(f); this.emit(f, "CRASH", crashR);
          this.patchJump(f, jt, f.code.length + 1);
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
          this.emit(f, "SETTABLE", br, ktblR, ir);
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
        const fi = this.compileFunction(e.args[0], f);
        const rtR = this.compileExpr(f, e.args[2]);
        const fnR = this.allocReg(f); this.emit(f, "CLOSURE", fnR, fi);
        const keyBytes = hexToBytes(keyHex);
        const ktblR = this.allocReg(f); this.emit(f, "NEWTABLE", ktblR);
        for (let i = 0; i < keyBytes.length; i++) {
          const br = this.allocReg(f); this.emit(f, "LOADK", br, this.const(f, keyBytes[i]));
          const ir = this.allocReg(f); this.emit(f, "LOADK", ir, this.const(f, i + 1));
          this.emit(f, "SETTABLE", br, ktblR, ir);
        }
        const cmpR = this.allocReg(f);
        this.emit(f, "EQ", cmpR, rtR, ktblR);
        const jt = this.emit(f, "JMPT", cmpR, 0);
        const crashR = this.allocReg(f); this.emit(f, "CRASH", crashR);
        this.patchJump(f, jt, f.code.length + 1);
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
        const fi = this.compileFunction(e.args[0], f);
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
        const fi = this.compileFunction(arg, f);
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
  // 
  return { ISA, REG_ARGS, Compiler, xorByte, xorStrBuild, hexToBytes };
});