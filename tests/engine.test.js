const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const nodeVm = require("node:vm");
const Crustfuscate = require("../crustfuscate.js");
const { clone, validate, walk } = require("../features/ast.js");
const { makeRng } = require("../features/rng.js");
const { applyFlatten } = require("../features/flatten.js");
const { ISA, Compiler } = require("../features/compiler.js");
const { permuteRegisters } = require("../features/registers.js");
const { encodeUtf8Hex, serializeConst, encryptInstruction, serializeFunc } = require("../features/serialization.js");
const { minifyLua } = require("../features/minifier.js");
const { emitLoop, handlerFor } = require("../features/vm.js");
const { randIdent } = require("../features/junk.js");
const { encodeAlphanumericBytes, alphanumericBlocks } = require("../features/loader.js");

function evaluate(node, env) {
  if (node.kind === "Number") return node.v;
  if (node.kind === "Name") return env[node.name];
  if (node.kind === "BinOp") {
    const left = evaluate(node.l, env);
    const right = evaluate(node.r, env);
    if (node.op === "+") return left + right;
    if (node.op === "==") return left === right;
  }
  if (node.kind === "True") return true;
  throw new Error("unsupported test expression: " + node.kind);
}

function execute(statements, env) {
  for (const statement of statements) {
    if (statement.kind === "Local") {
      statement.names.forEach((name, i) => { env[name] = evaluate(statement.exprs[i], env); });
    } else if (statement.kind === "Assign") {
      statement.targets.forEach((target, i) => { env[target.name] = evaluate(statement.exprs[i], env); });
    } else if (statement.kind === "If") {
      const clause = statement.clauses.find(item => evaluate(item.cond, env));
      if (clause && execute(clause.body, env)) return true;
    } else if (statement.kind === "While") {
      let iterations = 0;
      while (evaluate(statement.cond, env)) {
        if (++iterations > 100) throw new Error("test interpreter loop limit");
        if (execute(statement.body, env)) break;
      }
    } else if (statement.kind === "Break") {
      return true;
    } else {
      throw new Error("unsupported test statement: " + statement.kind);
    }
  }
  return false;
}

test("parse returns a validated AST and walks every node", () => {
  const ast = Crustfuscate.parse("local value = { answer = 42 }; return value.answer");
  const kinds = new Set();
  walk(ast, node => kinds.add(node.kind));
  assert.equal(ast.kind, "Chunk");
  assert.ok(kinds.has("Local"));
  assert.ok(kinds.has("Table"));
  assert.ok(kinds.has("Index"));
  assert.equal(validate(clone(ast)).kind, "Chunk");
  assert.throws(() => validate({ kind: "Chunk", body: [{ kind: "Mystery" }] }), /unknown AST node kind/);
});

test("Luau type aliases and annotations remain in the AST and compile away", () => {
  const source = [
    "export type Box<T> = { value: T, next: Box<T>? }",
    "local box<const>: Box<number> = { value = 42 }",
    "local function label<T>(value: T): T",
    "  return value",
    "end",
  ].join("\n");
  const ast = Crustfuscate.parse(source);
  assert.equal(ast.body[0].kind, "TypeAlias");
  assert.equal(ast.body[0].exported, true);
  assert.deepEqual(ast.body[0].genericParams, ["T"]);
  assert.match(ast.body[0].typeText, /Box < T > \?/);
  assert.equal(ast.body[1].types[0], "Box < number >");
  assert.equal(ast.body[1].attributes[0], "const");
  assert.equal(ast.body[2].func.paramTypes[0], "T");
  assert.equal(ast.body[2].func.returnType, "T");
  assert.equal(ast.body[2].func.genericParams[0].name, "T");
  assert.match(Crustfuscate.build(source, { seed: 12, preset: "fast", target: "luau" }), /Crustfuscate v2\.3\.3 \| target=luau/);
});

test("Luau if-expressions and type casts parse and compile", () => {
  const source = "local result: number = if true then 4 :: number else 0\nreturn result";
  const ast = Crustfuscate.parse(source);
  assert.equal(ast.body[0].exprs[0].kind, "IfExpr");
  assert.equal(ast.body[0].exprs[0].clauses[0].value.kind, "Cast");
  assert.match(Crustfuscate.build(source, { seed: 31, preset: "fast", target: "luau" }), /callFunc/);
});

test("Luau interpolated strings preserve expression parts", () => {
  const ast = Crustfuscate.parse('local name = "Luau"\nreturn `Hello {name}!`');
  const interpolation = ast.body[1].exprs[0];
  assert.equal(interpolation.kind, "InterpolatedString");
  assert.equal(interpolation.parts[1].kind, "Name");
  assert.match(Crustfuscate.build('return `value={2 + 3}`', {
    seed: 9,
    preset: "fast",
    target: "luau",
  }), /callFunc/);
});

test("flattened CFF preserves straight-line assignment order", () => {
  const original = {
    kind: "Chunk",
    body: [
      { kind: "Local", names: ["value"], exprs: [{ kind: "Number", v: 0 }] },
      { kind: "Assign", targets: [{ kind: "Name", name: "value" }],
        exprs: [{ kind: "BinOp", op: "+", l: { kind: "Name", name: "value" }, r: { kind: "Number", v: 1 } }] },
      { kind: "Assign", targets: [{ kind: "Name", name: "value" }],
        exprs: [{ kind: "BinOp", op: "+", l: { kind: "Name", name: "value" }, r: { kind: "Number", v: 2 } }] },
    ],
  };
  const flattened = applyFlatten(clone(original), makeRng(17));
  const before = {};
  const after = {};
  execute(original.body, before);
  execute(flattened.body, after);
  assert.equal(before.value, 3);
  assert.equal(after.value, before.value);
  assert.ok(flattened.body.some(statement => statement.kind === "While"));
});

test("control-flow flattening does not capture break/return inside do blocks", () => {
  const ast = {
    kind: "Chunk",
    body: [
      { kind: "Do", body: [{ kind: "Break" }] },
      { kind: "Assign", targets: [{ kind: "Name", name: "after" }],
        exprs: [{ kind: "Number", v: 1 }] },
    ],
  };
  const flattened = applyFlatten(clone(ast), makeRng(105));
  assert.equal(flattened.body.some(statement => statement.kind === "While"), false);
});

test("VM defines handlers for every compiler opcode", () => {
  for (const opcode of ISA) assert.ok(handlerFor(opcode).length, opcode);
  const runtime = emitLoop(ISA.map((_, index) => index), Object.fromEntries(ISA.map((name, index) => [index, name])));
  assert.match(runtime, /callFunc = function/);
  assert.match(runtime, /while pc <= #codeArr do/);
  assert.match(runtime, /op == __OPS\[/);
  assert.doesNotMatch(runtime, /op == \"[A-Z_]+\"/);
});

test("generated junk identifiers use the alphanumeric alphabet", () => {
  const rng = makeRng(42);
  for (let i = 0; i < 100; i++) {
    assert.match(randIdent(rng), /^__[a-zA-Z0-9]{6,12}$/);
  }
});

test("VM payload blocks encode bytes with alphanumeric characters", () => {
  const encoded = encodeAlphanumericBytes([0, 61, 62, 255]);
  assert.match(encoded, /^[A-Za-z0-9]+$/);
  assert.equal(alphanumericBlocks([0, 255], 4).length, 1);

  const built = Crustfuscate.build("return 7", { seed: 123, preset: "max" });
  assert.match(built, /local ALPH=/);
  assert.doesNotMatch(built, /local SBOX=\{/);
  assert.doesNotMatch(built, /local KEY=\{/);
  assert.doesNotMatch(built, /local BLOB="|local BLOB=\{/);
});

test("compiler jump offsets land on their exact target instructions", () => {
  const compiler = new Compiler(makeRng(8));
  compiler.compileFunction({
    kind: "Chunk",
    body: [{ kind: "While", cond: { kind: "True" }, body: [{ kind: "Break" }] }],
  });
  const code = compiler.functions[0].code;
  assert.equal(2 + code[1].args[1], 5);
  assert.equal(3 + code[2].args[0], 5);
  assert.equal(4 + code[3].args[0], 1);
});

test("string constants are UTF-8 encoded and cannot break serialization delimiters", () => {
  const value = "A\x01B\x02C\x03D\x04E\0雪";
  const encoded = serializeConst({ type: "string", v: value });
  assert.equal(encoded, "S" + encodeUtf8Hex(value));
  assert.doesNotMatch(encoded, /[\x00-\x04]/);
  assert.match(encoded, /^S(?:[0-9a-f]{2})+$/);
  const mangled = serializeConst({ type: "string", v: value }, { string: "Q" });
  assert.equal(mangled, "Q" + encodeUtf8Hex(value));
  const built = Crustfuscate.build("return \"A\\001B\\002雪\"", { seed: 4, preset: "fast" });
  assert.match(built, /unhex/);
  assert.match(built, /invalid string constant/);
});

test("instruction encoding preserves signed jumps and zero-fills unused operands", () => {
  const keys = { k0: 1, k1: 2, k2: 3, k3: 4, k4: 5 };
  const fields = encryptInstruction({ op: "JMP", args: [-1] }, { JMP: 11 }, keys)
    .split("\x01")
    .map(Number);
  assert.equal(fields.length, 5);

  function decodeWord(value, key) {
    let result = 0;
    for (let byte = 0; byte < 4; byte++) {
      result |= (((value >>> (byte * 8)) & 255) ^ key) << (byte * 8);
    }
    return result >>> 0;
  }

  assert.equal(decodeWord(fields[1], keys.k1), 0xFFFFFFFF);
  assert.deepEqual(fields.slice(2).map((value, index) => decodeWord(value, keys["k" + (index + 2)])), [0, 0, 0]);
  const decoder = emitLoop([11], { 11: "JMP" });
  assert.match(decoder, /if dec >= 2147483648 then dec = dec - 4294967296 end/);
  assert.match(decoder, /invalid instruction field count/);
  assert.match(decoder, /invalid opcode/);
});

test("compiler stages nested call arguments into a contiguous register window", () => {
  const ast = Crustfuscate.parse("return combine(left() + 1, right() * 2)");
  const compiler = new Compiler(makeRng(101));
  compiler.compileFunction(ast);
  const code = compiler.functions[0].code;
  const callSites = code.map((instruction, index) => ({ instruction, index }))
    .filter(item => item.instruction.op === "CALL");
  assert.equal(callSites.length, 3);
  const outer = callSites[2].instruction;
  const base = outer.args[0];
  assert.equal(outer.args[1], 2);
  assert.equal(code[callSites[2].index - 3].op, "MOVE");
  assert.equal(code[callSites[2].index - 2].op, "MOVE");
  assert.equal(code[callSites[2].index - 1].op, "MOVE");
  assert.ok(base >= 0);
});

test("compiler stages explicit return expressions contiguously", () => {
  const compiler = new Compiler(makeRng(102));
  compiler.compileFunction(Crustfuscate.parse("return first() + 1, second() * 2"));
  const code = compiler.functions[0].code;
  const ret = code.find(instruction => instruction.op === "RETURN");
  assert.equal(ret.args[1], 2);
  const base = ret.args[0];
  const moves = code.slice(-3, -1);
  assert.deepEqual(moves.map(instruction => instruction.op), ["MOVE", "MOVE"]);
  assert.deepEqual(moves.map(instruction => instruction.args[0]), [base, base + 1]);
});

test("VM call handler preserves nil-containing multiple return tuples", () => {
  const handler = handlerFor("CALL").join("\n");
  assert.match(handler, /local results=pack\(fn\(/);
  assert.match(handler, /R\[base\+k-1\]=results\[k\]/);
  const runtime = emitLoop([1], { 1: "CALL" });
  assert.match(runtime, /n=select\("#", \.\.\.\)/);
});

test("numeric for loops emit positive and negative step comparisons", () => {
  const compiler = new Compiler(makeRng(103));
  compiler.compileFunction(Crustfuscate.parse("for i = 5, 1, -1 do local x = i end"));
  const code = compiler.functions[0].code;
  assert.ok(code.some(instruction => instruction.op === "GT"));
  assert.ok(code.some(instruction => instruction.op === "LE"));
  assert.ok(code.some(instruction => instruction.op === "GE"));
  for (let pc = 1; pc <= code.length; pc++) {
    const instruction = code[pc - 1];
    if (instruction.op === "JMP") assert.ok(pc + instruction.args[0] >= 1 && pc + instruction.args[0] <= code.length + 1);
    if (instruction.op === "JMPF" || instruction.op === "JMPT") assert.ok(pc + instruction.args[1] >= 1 && pc + instruction.args[1] <= code.length + 1);
  }
});

test("vararg VM preserves false and nil slots", () => {
  const handler = handlerFor("VARARG").join("\n");
  assert.match(handler, /if k <= vaCount then/);
  assert.match(handler, /R\[a\[1\]\+k-1\]=nil/);
  const runtime = emitLoop([1], { 1: "VARARG" });
  assert.match(runtime, /vaCount = math.max\(0, nargs - F.nparams\)/);
  assert.match(runtime, /va\[i\] = args\[F.nparams \+ i\]/);
});

test("compiler resolves locals, parameters, and mutable closure captures", () => {
  const ast = Crustfuscate.parse([
    "local amount = 2",
    "local function add(value)",
    "  amount = amount + value",
    "  return amount",
    "end",
    "return add(3)",
  ].join("\n"));
  const compiler = new Compiler(makeRng(22));
  assert.equal(compiler.compileFunction(ast), 0);
  const main = compiler.functions[0];
  const add = compiler.functions[1];
  assert.equal(add.upvalues.length, 1);
  assert.deepEqual(add.upvalues[0], { instack: true, index: 1 });
  assert.ok(add.code.some(instruction => instruction.op === "GETUPVAL"));
  assert.ok(add.code.some(instruction => instruction.op === "SETUPVAL"));
  assert.equal(main.code.some(instruction =>
    instruction.op === "GETGLOBAL" && main.consts[instruction.args[1]].v === "amount"), false);
  const opcodeMap = Object.fromEntries(ISA.map((name, index) => [name, index + 1]));
  const keys = { k0: 1, k1: 2, k2: 3, k3: 4, k4: 5 };
  assert.match(serializeFunc(add, opcodeMap, keys), /;Ui1\u0003K/);
  const capturedRegister = add.upvalues[0].index;
  permuteRegisters(main, { shuffle: registers => registers.reverse() });
  assert.equal(add.upvalues[0].index, 3);
  assert.ok(add.upvalues[0].index >= 0 && add.upvalues[0].index < main.regs);
  const call = main.code.find(instruction => instruction.op === "CALL");
  assert.equal(call.args[0], 5); // call window is pinned as a contiguous range
  assert.equal(call.args[0] + 1, 6);
});

test("register permutation preserves implicit CALL and RETURN windows", () => {
  const compiler = new Compiler(makeRng(104));
  compiler.compileFunction(Crustfuscate.parse("return invoke(a() + 1, b() + 2)"));
  const fn = compiler.functions[0];
  const calls = fn.code.filter(instruction => instruction.op === "CALL");
  const returns = fn.code.filter(instruction => instruction.op === "RETURN");
  const beforeCalls = calls.map(instruction => instruction.args.slice());
  const beforeReturns = returns.map(instruction => instruction.args.slice());
  permuteRegisters(fn, { shuffle: values => values.reverse() });
  const afterCalls = fn.code.filter(instruction => instruction.op === "CALL");
  const afterReturns = fn.code.filter(instruction => instruction.op === "RETURN");
  assert.deepEqual(afterCalls.map(instruction => instruction.args), beforeCalls);
  assert.deepEqual(afterReturns.map(instruction => instruction.args), beforeReturns);
});

test("build records each declared target and rejects unknown target labels", () => {
  for (const target of ["lua51", "lua54", "luau"]) {
    const output = Crustfuscate.build("return 7", { target, preset: "fast", seed: 6 });
    assert.ok(output.startsWith("-- Crustfuscate v2.3.3 | target=" + target));
    assert.ok(output.includes("\nreturn(function()"));
    assert.ok(output.endsWith("end)()"));
  }
  assert.throws(() => Crustfuscate.build("return 7", { target: "unknown" }), /unsupported target/);
});

test("public build keeps deterministic output for a fixed seed", () => {
  const source = "local answer = 42; return answer";
  const options = { seed: 777, preset: "strong", target: "luau" };
  const output = Crustfuscate.build(source, options);
  assert.equal(output, Crustfuscate.build(source, options));
  assert.throws(() => Crustfuscate.build(source, { target: "lua99" }), /unsupported target/);
  for (const opcode of ISA) assert.equal(output.includes(JSON.stringify(opcode)), false, opcode);
  assert.equal((output.match(/\blocal OPK=/g) || []).length, 1);
  assert.ok(output.indexOf("local OPK=") < output.indexOf("local function __decInstr"));
  assert.equal((output.match(/\blocal function unxor/g) || []).length, 1);
  assert.ok(output.indexOf("local function unxor") < output.indexOf("local function __decInstr"));
  assert.match(output, /__verify\(\)/);
  assert.doesNotMatch(output, /pcall\(__verify\)/);
  assert.ok(output.includes("local _ENV = _ENV or (getfenv and getfenv(0)) or _G"));
});

test("Lua minifier preserves strings and the provenance watermark", () => {
  const source = [
    "-- Crustfuscate v2.3.3 | target=lua51 | preset=fast",
    "local text = \"keep  these -- bytes\" -- remove this comment",
    "return text",
  ].join("\n");
  const minified = minifyLua(source);
  assert.match(minified, /^-- Crustfuscate v2\.3\.3 \| target=lua51 \| preset=fast\n/);
  assert.ok(minified.includes('"keep  these -- bytes"'));
  assert.ok(!minified.includes("remove this comment"));
  assert.equal(minified.split("\n").length, 2);
});

test("browser modules load in dependency order", () => {
  const context = { performance: { now: () => 1 } };
  nodeVm.createContext(context);
  context.self = context;
  const modules = [
    "rng", "lexer", "parser", "ast", "macros", "junk", "flatten",
    "compiler", "registers", "serialization", "encryption", "vm",
    "loader", "minifier", "builder",
  ];
  for (const name of modules) {
    const source = fs.readFileSync(path.join(__dirname, "..", "features", name + ".js"), "utf8");
    nodeVm.runInContext(source, context, { filename: name + ".js" });
  }
  const entry = fs.readFileSync(path.join(__dirname, "..", "crustfuscate.js"), "utf8");
  nodeVm.runInContext(entry, context, { filename: "crustfuscate.js" });
  assert.equal(context.Crustfuscate.version, Crustfuscate.version);
  assert.match(context.Crustfuscate.build("return 3", { seed: 1, preset: "fast" }), /callFunc/);
});

test("compiler expands trailing calls in return lists and nested call arguments", () => {
  const ast = Crustfuscate.parse([
    "local function pair() return 1, nil, 3 end",
    "local function wrap(...) return pair(...) end",
    "return wrap(pair())",
  ].join("\n"));
  const compiler = new Compiler(makeRng(700));
  compiler.compileFunction(ast);
  const main = compiler.functions[0];
  const wrap = compiler.functions[2];
  assert.ok(main.code.some(ins => ins.op === "CALL" && ins.args[1] < 0));
  assert.ok(main.code.some(ins => ins.op === "RETURN" && ins.args[1] < 0));
  assert.ok(wrap.code.some(ins => ins.op === "VARARG" && ins.args[1] < 0));
  assert.ok(wrap.code.some(ins => ins.op === "CALL" && ins.args[1] < 0));
});

test("VM dynamic CALL and RETURN handlers preserve packed nil-containing tuples", () => {
  const call = handlerFor("CALL").join("\n");
  const ret = handlerFor("RETURN").join("\n");
  const va = handlerFor("VARARG").join("\n");
  assert.match(call, /local tail=multi\[base\+fixed\+1\]/);
  assert.match(call, /if nres < 0 then multi\[base\]=results/);
  assert.match(ret, /local tail=multi\[base\+fixed\]/);
  assert.match(ret, /return unpack\(out,1,out.n\)/);
  assert.match(va, /values=\{n=vaCount\}/);
});

test("local declarations request the exact fixed result count from calls and varargs", () => {
  const ast = Crustfuscate.parse([
    "local function take(...) local a, b, c = ...; return a, b, c end",
    "local x, y = take(4, 5, 6)",
    "return x, y",
  ].join("\n"));
  const compiler = new Compiler(makeRng(701));
  compiler.compileFunction(ast);
  const main = compiler.functions[0];
  const take = compiler.functions[1];
  assert.ok(main.code.some(ins => ins.op === "CALL" && ins.args[2] === 2));
  assert.ok(take.code.some(ins => ins.op === "VARARG" && ins.args[1] === 3));
});
