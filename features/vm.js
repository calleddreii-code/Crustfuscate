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
      case "LOADK": return ["R[a[1]] = K[a[2]+1]"];
      case "LOADNIL": return ["R[a[1]] = nil"];
      case "LOADBOOL": return ["R[a[1]] = (a[2] == 1)"];
      case "MOVE": return ["R[a[1]] = R[a[2]]", "if multi[a[2]] then multi[a[1]]=multi[a[2]]; multi[a[2]]=nil else multi[a[1]]=nil end"];
      case "ADD": return ["R[a[1]] = R[a[2]] + R[a[3]]"];
      case "SUB": return ["R[a[1]] = R[a[2]] - R[a[3]]"];
      case "MUL": return ["R[a[1]] = R[a[2]] * R[a[3]]"];
      case "DIV": return ["R[a[1]] = R[a[2]] / R[a[3]]"];
      case "MOD": return ["R[a[1]] = R[a[2]] % R[a[3]]"];
      case "POW": return ["R[a[1]] = R[a[2]] ^ R[a[3]]"];
      case "IDIV": return ["R[a[1]] = math.floor(R[a[2]] / R[a[3]])"];
      case "BAND": return ["R[a[1]] = __bitn(R[a[2]], R[a[3]], 1)"];
      case "BOR": return ["R[a[1]] = __bitn(R[a[2]], R[a[3]], 2)"];
      case "BXOR": return ["R[a[1]] = __bitn(R[a[2]], R[a[3]], 3)"];
      case "SHL": return ["R[a[1]] = R[a[2]] * 2^math.floor(R[a[3]])"];
      case "SHR": return ["R[a[1]] = math.floor(R[a[2]] / 2^math.floor(R[a[3]]))"];
      case "UNM": return ["R[a[1]] = -R[a[2]]"];
      case "NOT": return ["R[a[1]] = not R[a[2]]"];
      case "LEN": return ["R[a[1]] = #R[a[2]]"];
      case "BNOT": return ["R[a[1]] = -R[a[2]]-1"];
      case "CONCAT": return ["R[a[1]] = R[a[2]]..R[a[3]]"];
      case "TOSTRING": return ["R[a[1]] = tostring(R[a[2]])"];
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
        "local argv={n=0}",
        "if nargs2 < 0 then",
        "  local fixed=-nargs2-1",
        "  for k=1,fixed do argv.n=argv.n+1; argv[argv.n]=R[base+k] end",
        "  local tail=multi[base+fixed+1] or {n=0}",
        "  for k=1,tail.n do argv.n=argv.n+1; argv[argv.n]=tail[k] end",
        "else",
        "  for k=1,nargs2 do argv.n=argv.n+1; argv[argv.n]=R[base+k] end",
        "end",
        "local results=pack(fn(unpack(argv,1,argv.n)))",
        "if nres < 0 then multi[base]=results; R[base]=results[1]",
        "else multi[base]=nil; for k=1,nres do R[base+k-1]=results[k] end end",
      ];
      case "RETURN": return [
        "local base=a[1]",
        "local n=a[2]",
        "if n==0 then return end",
        "if n < 0 then",
        "  local fixed=-n-1",
        "  local out={n=0}",
        "  for k=1,fixed do out.n=out.n+1; out[out.n]=R[base+k-1] end",
        "  local tail=multi[base+fixed]",
        "  if tail then for k=1,tail.n do out.n=out.n+1; out[out.n]=tail[k] end end",
        "  return unpack(out,1,out.n)",
        "end",
        "return unpack(R, base, base+n-1)",
      ];
      case "NEWTABLE": return ["R[a[1]] = {}"];
      case "GETTABLE": return ["R[a[1]] = R[a[2]][R[a[3]]]"];
      case "SETTABLE": return ["R[a[2]][R[a[3]]] = R[a[1]]"];
      case "GETGLOBAL": return ["R[a[1]] = _ENV[K[a[2]+1]]"];
      case "SETGLOBAL": return ["_ENV[K[a[2]+1]] = R[a[1]]"];
      case "GETUPVAL": return [
        "local upvalue=upvalues[a[2]+1]",
        "R[a[1]]=upvalue[1][upvalue[2]]",
      ];
      case "SETUPVAL": return [
        "local upvalue=upvalues[a[2]+1]",
        "upvalue[1][upvalue[2]]=R[a[1]]",
      ];
      case "CLOSURE": return ["R[a[1]] = makeClosure(a[2], upvalues, R)"];
      case "VARARG": return ["local n=a[2]", "if n < 0 then local values={n=vaCount}; for k=1,vaCount do values[k]=va[k] end; multi[a[1]]=values; R[a[1]]=values[1]", "else multi[a[1]]=nil; for k=1,n do if k <= vaCount then R[a[1]+k-1]=va[k] else R[a[1]+k-1]=nil end end end"];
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
      case "MORPH_PRE": return [
        "local ok,res = pcall(function() return makeClosure(a[2], upvalues, R)() end)",
        "if not ok or res ~= K[a[3]+1] then error('crustfuscate: precheck failed') end",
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
      default: throw new Error("unknown VM opcode: " + name);
    }
  }

  function emitLoop(dispatchOrder, nameFor) {
    const lines = [`
local function __decInstr(raw)
  local f = {}
  local i = 1
  while true do
    local e = string.find(raw, "\\1", i, true)
    local v
    if e then v = raw:sub(i, e-1); i = e + 1 else v = raw:sub(i); i = nil end
    local n = tonumber(v)
    if not n then error("crustfuscate: invalid instruction field") end
    f[#f+1] = n
    if not i then break end
  end
  if #f ~= 5 then error("crustfuscate: invalid instruction field count") end
  local op = f[1]
  local args = {}
  for i = 2, #f do
    local k = OPK[i]
    local v = f[i]
    local b0 = unxor(v % 256, k)
    local b1 = unxor(math.floor(v/256) % 256, k)
    local b2 = unxor(math.floor(v/65536) % 256, k)
    local b3 = unxor(math.floor(v/16777216) % 256, k)
    local dec = (b0 + b1*256 + b2*65536 + b3*16777216) % 4294967296
    if dec >= 2147483648 then dec = dec - 4294967296 end
    args[#args+1] = dec
  end
  return op, args
end

local __bitn = function(a,b,op)
  local r = 0
  local bit = 1
  for _=1,32 do
    local aa = a % 2
    local bb = b % 2
    local take
    if op == 1 then take = (aa==1 and bb==1)
    elseif op == 2 then take = (aa==1 or bb==1)
    else take = (aa~=bb)
    end
    if take then r = r + bit end
    a = math.floor(a/2); b = math.floor(b/2); bit = bit*2
  end
  return r
end

local callFunc
local function pack(...)
  return {n=select("#", ...), ...}
end

local function makeClosure(fi, upvalues, registers)
  local child = __funcs[fi+1]
  if not child then error("crustfuscate: invalid function index") end
  local captured = {}
  for i, descriptor in ipairs(child.upvalues) do
    if descriptor.instack then
      captured[i] = {registers, descriptor.index}
    else
      captured[i] = upvalues[descriptor.index+1]
    end
  end
  return function(...) return callFunc(fi, captured, ...) end
end

callFunc = function(fi, upvalues, ...)
  local F = __funcs[fi+1]
  if not F then error("crustfuscate: invalid function index") end
  upvalues = upvalues or {}
  local R = {}
  local multi = {}
  local nargs = select("#", ...)
  local args = {...}
  for i = 0, F.nparams - 1 do R[i] = args[i+1] end
  local va = {}
  local vaCount = 0
  if F.vararg then
    vaCount = math.max(0, nargs - F.nparams)
    for i = 1, vaCount do va[i] = args[F.nparams + i] end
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
  local _ENV = _ENV or (getfenv and getfenv(0)) or _G
  while pc <= #codeArr do
    local op, a = __decInstr(codeArr[pc])`];

    lines.push("    if false then");
    for (let i = 0; i < dispatchOrder.length; i++) {
      const idx = dispatchOrder[i];
      const name = nameFor[idx];
      if (!name) throw new Error("missing VM handler for opcode id " + idx);
      lines.push("    elseif op == __OPS[" + (i + 1) + "] then");
      for (const line of handlerFor(name)) lines.push(line);
    }
    lines.push("    else error('crustfuscate: invalid opcode')", "    end", "    pc = pc + 1", "  end", "end");
    return lines.join("\n");
  }

  return { handlerFor, emitLoop };
});
