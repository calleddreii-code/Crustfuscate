(function (root, factory) {
  const api = factory(typeof module !== "undefined" && module.exports
    ? { vm: require("./vm.js") }
    : { vm: root.CrustfuscateFeatures.vm });
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else {
    root.CrustfuscateFeatures = root.CrustfuscateFeatures || {};
    root.CrustfuscateFeatures.loader = api;
  }
})(typeof self !== "undefined" ? self : this, function (deps) {
  "use strict";
  const { emitLoop } = deps.vm;
  const { mangleOpcodeId, OPCODE_TOKEN_ALPHABET } = typeof module !== "undefined" && module.exports
    ? require("./serialization.js")
    : globalThis.CrustfuscateFeatures.serialization;

  // SECTION 11: LOADER EMITTER
  //=====================================================================
  function emitByteString(s) {
    const parts = [];
    for (let i = 0; i < s.length; i++) parts.push("\\" + s.charCodeAt(i));
    return '"' + parts.join("") + '"';
  }

  function encodeAlphanumericBytes(bytes) {
    const alphabet = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
    let out = "";
    for (const value of bytes) {
      const b = value & 0xFF;
      out += alphabet.charAt(Math.floor(b / 62)) + alphabet.charAt(b % 62);
    }
    return out;
  }

  function alphanumericBlocks(bytes, size) {
    const encoded = encodeAlphanumericBytes(bytes);
    const blocks = [];
    for (let i = 0; i < encoded.length; i += size) blocks.push(encoded.slice(i, i + size));
    return blocks;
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

  function genLoader(rng, encryptedBlob, key, sbox, opcodeMap, keys, mainFi, integritySum, integrityAdler, typeMap, opcodeScramble) {
    const nameFor = {};
    for (const name in opcodeMap) nameFor[mangleOpcodeId(opcodeMap[name], opcodeScramble)] = name;

    const dispatchOrder = [];
    for (const k in nameFor) dispatchOrder.push(parseInt(k, 10));
    rng.shuffle(dispatchOrder);
    const dispatchBlocks = alphanumericBlocks(
      dispatchOrder.map(id => (id ^ keys.k0) & 0xFF),
      96
    );

    const sboxBytes = [];
    for (let i = 0; i < 256; i++) sboxBytes.push(sbox[i]);
    const sboxBlocks = alphanumericBlocks(sboxBytes, 128);

    const keyBytes = [];
    for (let i = 0; i < key.length; i++) keyBytes.push(key.charCodeAt(i));
    const keyBlocks = alphanumericBlocks(keyBytes, 32);

    const opkBlocks = alphanumericBlocks([
      keys.k0, keys.k1, keys.k2, keys.k3, keys.k4,
    ], 10);

    const integrityBlocks = alphanumericBlocks([
      integritySum & 0xFF,
      (integritySum >>> 8) & 0xFF,
      (integritySum >>> 16) & 0xFF,
      (integritySum >>> 24) & 0xFF,
    ], 8);
    const adlerBlocks = alphanumericBlocks([
      integrityAdler & 0xFF,
      (integrityAdler >>> 8) & 0xFF,
      (integrityAdler >>> 16) & 0xFF,
      (integrityAdler >>> 24) & 0xFF,
    ], 8);

    const blobBytes = [];
    for (let i = 0; i < encryptedBlob.length; i++) blobBytes.push(encryptedBlob.charCodeAt(i));
    const blobBlocks = alphanumericBlocks(blobBytes, 96);
    typeMap = typeMap || {
      integer: "N",
      double: "D",
      string: "S",
      boolean: "B",
      nil: "Z",
      unknown: "?",
    };
    const typeMapStr = "{integer=" + JSON.stringify(typeMap.integer) +
      ",double=" + JSON.stringify(typeMap.double) +
      ",string=" + JSON.stringify(typeMap.string) +
      ",boolean=" + JSON.stringify(typeMap.boolean) +
      ",[\"nil\"]=" + JSON.stringify(typeMap.nil) +
      ",unknown=" + JSON.stringify(typeMap.unknown) + "}";

    const L = [];
    L.push("-- [[ Obfuscated using Crustfuscate discord.gg/J73hGz7NJq https://custfuscate.cv/ ]]");
    L.push("return setmetatable({}, {__call=function()");
    L.push("if type(string)~='table' or type(string.find)~='function' or type(string.sub)~='function' or type(string.byte)~='function' or type(string.char)~='function' or type(string.gmatch)~='function' or type(string.match)~='function' then error('crustfuscate: incompatible Lua environment (string library)',0) end");
    L.push("if type(table)~='table' or type(table.concat)~='function' or type(ipairs)~='function' then error('crustfuscate: incompatible Lua environment (table library)',0) end");
    L.push("if type(math)~='table' or type(math.floor)~='function' or type(math.max)~='function' then error('crustfuscate: incompatible Lua environment (math library)',0) end");
    L.push("if type(tonumber)~='function' or type(tostring)~='function' or type(pcall)~='function' or type(select)~='function' or type(pairs)~='function' then error('crustfuscate: incompatible Lua environment (base library)',0) end");
    L.push("if type(table.unpack or unpack)~='function' then error('crustfuscate: incompatible Lua environment (unpack)',0) end");
    L.push("local unpack = table.unpack or unpack");
    L.push(MORPH_EVAL_LUA.trim());                   // FIX #1
    L.push("local __cf = {}");
    L.push("local TYPE=" + typeMapStr);
    L.push("local ALPH='0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'");
    L.push("local function __bytes(blocks)");
    L.push("  local out={}");
    L.push("  for _,block in ipairs(blocks) do");
    L.push("    if #block%2~=0 then error('crustfuscate: invalid encoded data') end");
    L.push("    for i=1,#block,2 do");
    L.push("      local hi=string.find(ALPH,block:sub(i,i),1,true)");
    L.push("      local lo=string.find(ALPH,block:sub(i+1,i+1),1,true)");
    L.push("      if not hi or not lo then error('crustfuscate: invalid encoded data') end");
    L.push("      hi=hi-1; lo=lo-1");
    L.push("      out[#out+1]=hi*62+lo");
    L.push("    end");
    L.push("  end");
    L.push("  return out");
    L.push("end");
    L.push("local OPK=__bytes({" + opkBlocks.map(block => JSON.stringify(block)).join(",") + "})");
    L.push("local function unxor(b,k) local r=0 local bit=1 for _=1,8 do local aa=b%2 local bb=k%2 if aa~=bb then r=r+bit end b=math.floor(b/2) k=math.floor(k/2) bit=bit*2 end return r end");
    L.push("do");
    L.push("  local SBOX=__bytes({" + sboxBlocks.map(block => JSON.stringify(block)).join(",") + "})");
    L.push("  local KEY=__bytes({" + keyBlocks.map(block => JSON.stringify(block)).join(",") + "})");
    L.push("  local BLOB=__bytes({" + blobBlocks.map(block => JSON.stringify(block)).join(",") + "})");
    L.push("  local IB=__bytes({" + integrityBlocks.map(block => JSON.stringify(block)).join(",") + "})");
    L.push("  local INTEGRITY=IB[1]*1.0+IB[2]*256.0+IB[3]*65536.0+IB[4]*16777216.0");
    L.push("  local AB=__bytes({" + adlerBlocks.map(block => JSON.stringify(block)).join(",") + "})");
    L.push("  local ADLER=AB[1]*1.0+AB[2]*256.0+AB[3]*65536.0+AB[4]*16777216.0");
    L.push("  local function unrot(b,r) return (b % 2^r) * 2^(8-r) + math.floor(b/2^r) end");
    L.push("  local function invsbox(b) for i=0,255 do if SBOX[i+1]==b then return i end end return b end");
    L.push("  local d={}");
    L.push("  for i=1,#BLOB do d[i]=BLOB[i] end");
    L.push("  for i=1,#d do d[i]=unxor(d[i],(i-1)%256) end");
    L.push("  for i=1,#d do d[i]=unrot(d[i],3) end");
    L.push("  for i=1,#d do d[i]=invsbox(d[i]) end");
    L.push("  local klen=#KEY");
    L.push("  for i=1,#d do d[i]=unxor(d[i],KEY[((i-1)%klen)+1]) end");
    L.push("  local plain='' for i=1,#d do plain=plain..string.char(d[i]) end");
    L.push("  local sum=0 for i=1,#plain do sum=(sum*31.0+plain:byte(i))%4294967291.0 end");
    L.push("  if sum ~= INTEGRITY then error('crustfuscate: tamper detected') end");
    L.push("  local a,b=1,0 for i=1,#plain do a=(a+plain:byte(i))%65521; b=(b+a)%65521 end");
    L.push("  if b*65536.0+a ~= ADLER then error('crustfuscate: tamper detected (secondary integrity check)') end");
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
    L.push("      local nparams, vararg, regs, native, upvalueStr = header:match('P(%d+);V(%d);R(%d+);N(%d+);U(.*)')");
    L.push("      nparams=tonumber(nparams); vararg=tonumber(vararg)==1; regs=tonumber(regs); native=tonumber(native)==1");
    L.push("      local upvalues={}");
    L.push("      for kind, index in string.gmatch(upvalueStr, '([iu])(%d+)') do");
    L.push("        upvalues[#upvalues+1]={instack=(kind=='i'), index=tonumber(index)}");
    L.push("      end");
    L.push("      local function unhex(value)");
    L.push("        local out={}");
    L.push("        for i=1,#value,2 do");
    L.push("          local byte=tonumber(value:sub(i,i+1),16)");
    L.push("          if not byte then error('crustfuscate: invalid string constant') end");
    L.push("          out[#out+1]=string.char(byte)");
    L.push("        end");
    L.push("        return table.concat(out)");
    L.push("      end");
    L.push("      local consts={}");
    L.push("      if #constsStr>0 then");
    L.push("        local i=1");
    L.push("        local ci=0");
    L.push("        while true do");
    L.push("          local e=string.find(constsStr,'\\1',i,true)");
    L.push("          local c");
    L.push("          if e then c=constsStr:sub(i,e-1); i=e+1 else c=constsStr:sub(i); i=nil end");
    L.push("          if #c>0 then");
    L.push("            local t=c:sub(1,1); local v=c:sub(2)");
    L.push("            ci=ci+1");
    L.push("            if t==TYPE.integer then consts[ci]=tonumber(v)");
    L.push("            elseif t==TYPE.double then consts[ci]=tonumber(v)");
    L.push("            elseif t==TYPE.string then consts[ci]=unhex(v)");
    L.push("            elseif t==TYPE.boolean then consts[ci]=(v=='1')");
    L.push("            elseif t==TYPE[\"nil\"] then consts[ci]=nil");
    L.push("            else consts[ci]=nil end");
    L.push("          end");
    L.push("          if not i then break end");
    L.push("        end");
    L.push("      end");
    L.push("      __funcs[#__funcs+1]={nparams=nparams, vararg=vararg, regs=regs, native=native, upvalues=upvalues, consts=consts, codeStr=codeStr, opk=OPK}");
    L.push("    end");
    L.push("    if not fi then break end");
    L.push("  end");
    L.push("end");

    L.push("local function __verify()");
    L.push("  if #__funcs == 0 then error('crustfuscate: missing function table') end");
    L.push("  for _,F in ipairs(__funcs) do");
    L.push("    if type(F.nparams) ~= 'number' or F.nparams < 0 or F.nparams % 1 ~= 0 then error('crustfuscate: invalid parameter count') end");
    L.push("    if type(F.regs) ~= 'number' or F.regs < F.nparams or F.regs % 1 ~= 0 then error('crustfuscate: invalid register count') end");
    L.push("    if type(F.codeStr) ~= 'string' or #F.codeStr == 0 then error('crustfuscate: invalid function code') end");
    L.push("    for _,upvalue in ipairs(F.upvalues) do");
    L.push("      if type(upvalue.index) ~= 'number' or upvalue.index < 0 or upvalue.index % 1 ~= 0 then error('crustfuscate: invalid upvalue index') end");
    L.push("    end");
    L.push("  end");
    L.push("end");
    L.push("__verify()");

    L.push("local __OPS=__bytes({" + dispatchBlocks.map(block => JSON.stringify(block)).join(",") + "})");

    L.push(emitLoop(dispatchOrder, nameFor, OPCODE_TOKEN_ALPHABET));
    L.push("return callFunc(" + mainFi + ")");
    L.push("end})()");

    return L.join("\n");
  }

  //=====================================================================
  // 
  return { emitByteString, encodeAlphanumericBytes, alphanumericBlocks, genLoader };
});