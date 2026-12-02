(function (root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else {
    root.CrustfuscateFeatures = root.CrustfuscateFeatures || {};
    root.CrustfuscateFeatures.vm = api;
  }
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  function handlerFor(name) {
    switch (name) {
      case "LOADK": return ["R[a1] = K[a2+1]"];
      case "LOADNIL": return ["R[a1] = nil"];
      case "LOADBOOL": return ["R[a1] = (a2 == 1)"];
      case "MOVE": return [
        "R[a1] = R[a2]",
        "if multi[a2] then multi[a1] = multi[a2]; multi[a2] = nil else multi[a1] = nil end",
      ];
      case "ADD": return ["R[a1] = R[a2] + R[a3]"];
      case "SUB": return ["R[a1] = R[a2] - R[a3]"];
      case "MUL": return ["R[a1] = R[a2] * R[a3]"];
      case "DIV": return ["R[a1] = R[a2] / R[a3]"];
      case "MOD": return ["R[a1] = R[a2] % R[a3]"];
      case "POW": return ["R[a1] = R[a2] ^ R[a3]"];
      case "IDIV": return ["R[a1] = __idiv(R[a2], R[a3])"];
      case "BAND": return ["R[a1] = __band(R[a2], R[a3])"];
      case "BOR": return ["R[a1] = __bor(R[a2], R[a3])"];
      case "BXOR": return ["R[a1] = __bxor(R[a2], R[a3])"];
      case "SHL": return ["R[a1] = __shl(R[a2], R[a3])"];
      case "SHR": return ["R[a1] = __shr(R[a2], R[a3])"];
      case "UNM": return ["R[a1] = -R[a2]"];
      case "NOT": return ["R[a1] = not R[a2]"];
      case "LEN": return ["R[a1] = #R[a2]"];
      case "BNOT": return ["R[a1] = __bnot(R[a2])"];
      case "CONCAT": return ["R[a1] = __concat(R, a2, a3)"];
      case "TOSTRING": return ["R[a1] = tostring(R[a2])"];
      case "EQ": return ["R[a1] = (R[a2] == R[a3])"];
      case "NE": return ["R[a1] = (R[a2] ~= R[a3])"];
      case "LT": return ["R[a1] = (R[a2] < R[a3])"];
      case "LE": return ["R[a1] = (R[a2] <= R[a3])"];
      case "GT": return ["R[a1] = (R[a2] > R[a3])"];
      case "GE": return ["R[a1] = (R[a2] >= R[a3])"];
      case "JMP": return ["pc = pc + a1 - 1"];
      case "JMPT": return ["if R[a1] then pc = pc + a2 - 1 end"];
      case "JMPF": return ["if not R[a1] then pc = pc + a2 - 1 end"];
      case "CALL": return [
        "local base = a1",
        "local nres = a3",
        "local fn = R[base]",
        "if type(fn) ~= 'function' then error('crustfuscate: attempt to call a '..type(fn)..' value') end",
        "local results",
        "if a2 < 0 then",
        "  local fixed = -a2 - 1",
        "  local tail = multi[base + fixed + 1]",
        "  local tn = tail and tail.n or 0",
        "  local argv = {n = fixed + tn}",
        "  for k = 1, fixed do argv[k] = R[base + k] end",
        "  if tail then for k = 1, tn do argv[fixed + k] = tail[k] end end",
        "  results = pack(fn(unpack(argv, 1, argv.n)))",
        "else",
        "  local argv = {n = a2}",
        "  for k = 1, a2 do argv[k] = R[base + k] end",
        "  results = pack(fn(unpack(argv, 1, argv.n)))",
        "end",
        "if nres < 0 then multi[base] = results; R[base] = results[1]",
        "else multi[base] = nil; for k = 1, nres do R[base + k - 1] = results[k] end end",
      ];
      case "RETURN": return [
        "local base = a1",
        "local n = a2",
        "if n == 0 then return end",
        "if n < 0 then",
        "  local fixed = -n - 1",
        "  local tail = multi[base + fixed]",
        "  local tn = tail and tail.n or 0",
        "  local out = {n = fixed + tn}",
        "  for k = 1, fixed do out[k] = R[base + k - 1] end",
        "  if tail then for k = 1, tn do out[fixed + k] = tail[k] end end",
        "  return unpack(out, 1, out.n)",
        "end",
        "return unpack(R, base, base + n - 1)",
      ];
      case "NEWTABLE": return ["R[a1] = {}"];
      case "GETTABLE": return ["R[a1] = R[a2][R[a3]]"];
      case "SETTABLE": return ["R[a2][R[a3]] = R[a1]"];
      case "GETGLOBAL": return ["R[a1] = _ENV[K[a2+1]]"];
      case "SETGLOBAL": return ["_ENV[K[a2+1]] = R[a1]"];
      case "GETUPVAL": return [
        "local upvalue = upvalues[a2+1]",
        "R[a1] = upvalue[1][upvalue[2]]",
      ];
      case "SETUPVAL": return [
        "local upvalue = upvalues[a2+1]",
        "upvalue[1][upvalue[2]] = R[a1]",
      ];
      case "CLOSURE": return ["R[a1] = makeClosure(a2, upvalues, R)"];
      case "VARARG": return [
        "local n = a2",
        "if n < 0 then",
        "  local values = {n = vaCount}",
        "  for k = 1, vaCount do values[k] = va[k] end",
        "  multi[a1] = values; R[a1] = values[1]",
        "else",
        "  multi[a1] = nil",
        "  for k = 1, n do R[a1 + k - 1] = (k <= vaCount) and va[k] or nil end",
        "end",
      ];
      case "MORPH_STR": return [
        "local mode = a4",
        "if mode == 1 or mode == nil then R[a1] = morphEval(R[a2], R[a3], 1)",
        "elseif mode == 3 then R[a1] = morphEval(R[a2], R[a3], 3)",
        "else R[a1] = R[a2] end",
      ];
      case "MORPH_PRE": return [
        "local ok, res = pcall(makeClosure, a2, upvalues, R)",
        "if ok then ok, res = pcall(res) end",
        "if not ok or res ~= K[a3+1] then error('crustfuscate: precheck failed') end",
        "R[a1] = res",
      ];
      case "DUMMY": return ["-- dummy"];
      case "CRASH": return ["error('crustfuscate: crash')"];
      case "TNEW": return [
        "local sz = a2",
        "stackallocs[a1] = {arr = {}, base = (a3 == 0) and 0 or 1, size = sz}",
        "R[a1] = stackallocs[a1]",
      ];
      case "TGET": return [
        "local h = stackallocs[a2]",
        "if not h then error('crustfuscate: invalid stack handle') end",
        "R[a1] = h.arr[R[a3]]",
      ];
      case "TSET": return [
        "local h = stackallocs[a1]",
        "if not h then error('crustfuscate: invalid stack handle') end",
        "h.arr[R[a2]] = R[a3]",
      ];
      case "TLEN": return [
        "local h = stackallocs[a2]",
        "if not h then error('crustfuscate: invalid stack handle') end",
        "R[a1] = h.size",
      ];
      case "TPUSH": return [
        "local h = stackallocs[a1]",
        "if not h then error('crustfuscate: invalid stack handle') end",
        "h.size = h.size + 1",
        "h.arr[h.base + h.size - 1] = R[a2]",
      ];
      case "TPOP": return [
        "local h = stackallocs[a1]",
        "if not h then error('crustfuscate: invalid stack handle') end",
        "if h.size <= 0 then error('crustfuscate: stack underflow') end",
        "local idx = h.base + h.size - 1",
        "R[a2] = h.arr[idx]",
        "h.arr[idx] = nil",
        "h.size = h.size - 1",
      ];
      default: throw new Error("unknown VM opcode: " + name);
    }
  }

  function emitLoop(dispatchOrder, nameFor, opcodeTokenAlphabet) {
    if (typeof opcodeTokenAlphabet !== "string" || opcodeTokenAlphabet.length !== 16) {
      throw new TypeError("opcode token alphabet must contain 16 characters");
    }

    // Build the per-op decode table once, at emit time, so the runtime never
    // has to search the alphabet or branch on field position.
    const lines = [`
local __ALPHA = "${opcodeTokenAlphabet}"
local __ALPHA_MAP = {}
for i = 1, 16 do __ALPHA_MAP[__ALPHA:sub(i, i)] = i - 1 end

-- ---- native bitwise shims -------------------------------------------------
local __has_native = (function()
  local ok = pcall(function() return 1 & 1 end)
  return ok
end)()

local __band, __bor, __bxor, __bnot, __shl, __shr

if __has_native then
  __band = function(a, b) return a & b end
  __bor  = function(a, b) return a | b end
  __bxor = function(a, b) return a ~ b end
  __bnot = function(a) return ~a end
  __shl  = function(a, b) return a << b end
  __shr  = function(a, b) return a >> b end
else
  local function bitop(a, b, op)
    local r, bit = 0, 1
    for _ = 1, 32 do
      local aa, bb = a % 2, b % 2
      local take
      if op == 1 then take = (aa == 1 and bb == 1)
      elseif op == 2 then take = (aa == 1 or bb == 1)
      else take = (aa ~= bb) end
      if take then r = r + bit end
      a = (a - aa) / 2
      b = (b - bb) / 2
      bit = bit * 2
    end
    return r
  end
  __band = function(a, b) return bitop(a, b, 1) end
  __bor  = function(a, b) return bitop(a, b, 2) end
  __bxor = function(a, b) return bitop(a, b, 3) end
  __bnot = function(a) return -a - 1 end
  __shl  = function(a, b) return (a % 2^32) * 2^b % 2^32 end
  __shr  = function(a, b) return math.floor((a % 2^32) / 2^b) end
end

local function __idiv(a, b)
  if b == 0 then return a / 0 end
  return math.floor(a / b)
end

local function __concat(R, from, to)
  local parts = {}
  for i = from, to do parts[#parts + 1] = R[i] end
  return table.concat(parts)
end

local function pack(...)
  return {n = select("#", ...), ...}
end

local callFunc
local function makeClosure(fi, upvalues, registers)
  local child = __funcs[fi + 1]
  if not child then error("crustfuscate: invalid function index") end
  local captured = {}
  for i, descriptor in ipairs(child.upvalues) do
    if descriptor.instack then
      captured[i] = {registers, descriptor.index}
    else
      captured[i] = upvalues[descriptor.index + 1]
    end
  end
  return function(...) return callFunc(fi, captured, ...) end
end

local function __decode(codeStr, OPK)
  local decoded = {}
  local instructionStart = 1
  local fieldSep = string.char(1)
  local instructionSep = string.char(2)

  local function readField(instruction, start)
    local finish = string.find(instruction, fieldSep, start, true)
    if not finish then error("crustfuscate: invalid instruction data") end
    return instruction:sub(start, finish - 1), finish + 1
  end

  local function decodeOperand(value, key)
    value = tonumber(value)
    if not value then error("crustfuscate: invalid instruction operand") end
    local b0 = __bxor(value % 256, key)
    local b1 = __bxor(math.floor(value / 256) % 256, key)
    local b2 = __bxor(math.floor(value / 65536) % 256, key)
    local b3 = __bxor(math.floor(value / 16777216) % 256, key)
    local result = b0 + b1 * 256 + b2 * 65536 + b3 * 16777216
    if result >= 2147483648 then result = result - 4294967296 end
    return result
  end

  while instructionStart <= #codeStr do
    local instructionEnd = string.find(codeStr, instructionSep, instructionStart, true)
    local instruction
    if instructionEnd then
      instruction = codeStr:sub(instructionStart, instructionEnd - 1)
      instructionStart = instructionEnd + 1
    else
      instruction = codeStr:sub(instructionStart)
      instructionStart = #codeStr + 1
    end

    local token, cursor = readField(instruction, 1)
    if #token ~= 2 then error("crustfuscate: invalid opcode token") end
    local high = __ALPHA_MAP[token:sub(1, 1)]
    local low = __ALPHA_MAP[token:sub(2, 2)]
    if high == nil or low == nil then error("crustfuscate: invalid opcode token") end
    local op = high * 16 + low
    local a1, a2, a3, a4
    a1, cursor = readField(instruction, cursor)
    a2, cursor = readField(instruction, cursor)
    a3, cursor = readField(instruction, cursor)
    a4 = instruction:sub(cursor)
    decoded[#decoded + 1] = {
      op,
      decodeOperand(a1, OPK[2]),
      decodeOperand(a2, OPK[3]),
      decodeOperand(a3, OPK[4]),
      decodeOperand(a4, OPK[5]),
    }
  end

  return decoded
end

callFunc = function(fi, upvalues, ...)
  local F = __funcs[fi + 1]
  if not F then error("crustfuscate: invalid function index") end
  upvalues = upvalues or {}

  local R = {}
  local multi = {}
  local nargs = select("#", ...)
  local args = {...}
  for i = 0, F.nparams - 1 do R[i] = args[i + 1] end

  local va, vaCount = {}, 0
  if F.vararg then
    vaCount = math.max(0, nargs - F.nparams)
    for i = 1, vaCount do va[i] = args[F.nparams + i] end
  end

  local pc = 1
  local K = F.consts
  local OPK = F.opk
  local code = F.decoded
  if not code then
    code = __decode(F.codeStr, OPK)
    F.decoded = code
  end
  local ncode = #code
  local stackallocs = {}

  while pc <= ncode do
    local instruction = code[pc]
    local op, a1, a2, a3, a4 =
      instruction[1], instruction[2], instruction[3], instruction[4], instruction[5]`];

    lines.push("    if false then");
    for (let i = 0; i < dispatchOrder.length; i++) {
      const idx = dispatchOrder[i];
      const name = nameFor[idx];
      if (!name) throw new Error("missing VM handler for opcode id " + idx);
      lines.push("    elseif op == __OPS[" + (i + 1) + "] then");
      for (const line of handlerFor(name)) lines.push(line);
    }
    lines.push(
      "    else error('crustfuscate: invalid opcode')",
      "    end",
      "    pc = pc + 1",
      "  end",
      "end"
    );
    return lines.join("\n");
  }

  return { handlerFor, emitLoop };
});