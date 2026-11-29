--! Crustfuscate v1.1 — Single-file obfuscator (patched: web-safe)
--! Lua 5.1+ / 5.4 / Luau compatible for the *host*; output targets are selectable.
--! Usage: lua crustfuscate.lua --input script.lua --output out.lua --target lua51 --preset standard
--!
--! Macro prefix: CFS. All CFS_* identifiers are reserved.

local Crustfuscate = {}

--=====================================================================
-- SECTION 1: RNG / HASH
--=====================================================================

local function make_rng(seed)
    if not seed then
        seed = os.time() + math.floor(os.clock() * 100000)
    end
    seed = seed % 2147483647
    if seed == 0 then seed = 1 end
    local s = seed
    local self = {}
    function self:next()
        s = (s * 16807) % 2147483647
        return s
    end
    function self:byte()
        return self:next() % 256
    end
    function self:int(lo, hi)
        return lo + (self:next() % (hi - lo + 1))
    end
    function self:shuffle(tbl)
        for i = #tbl, 2, -1 do
            local j = self:int(1, i)
            tbl[i], tbl[j] = tbl[j], tbl[i]
        end
        return tbl
    end
    return self
end

--=====================================================================
-- SECTION 2: LEXER
--=====================================================================

local KEYWORDS = {
    ["and"]=true,["break"]=true,["do"]=true,["else"]=true,["elseif"]=true,
    ["end"]=true,["false"]=true,["for"]=true,["function"]=true,["goto"]=true,
    ["if"]=true,["in"]=true,["local"]=true,["nil"]=true,["not"]=true,
    ["or"]=true,["repeat"]=true,["return"]=true,["then"]=true,["true"]=true,
    ["until"]=true,["while"]=true,
    ["continue"]=true,
}

local OPERATORS = {
    ["+"]=true,["-"]=true,["*"]=true,["/"]=true,["%"]=true,["^"]=true,["#"]=true,
    ["=="]=true,["~="]=true,["<="]=true,[">="]=true,["<"]=true,[">"]=true,["="]=true,
    ["("]=true,[")"]=true,["{"]=true,["}"]=true,["["]=true,["]"]=true,
    [";"]=true,[":"]=true,[","]=true,["."]=true,[".."]=true,["..."]=true,
    ["&"]=true,["|"]=true,["~"]=true,["<<"]=true,[">>"]=true,["//"]=true,
    ["+="]=true,["-="]=true,["*="]=true,["/="]=true,["%="]=true,["^="]=true,["..="]=true,["->"]=true,["::"]=true,
}

local function isdigit(c) return c >= "0" and c <= "9" end
local function isalpha(c) return (c >= "a" and c <= "z") or (c >= "A" and c <= "Z") or c == "_" end
local function isalnum(c) return isalpha(c) or isdigit(c) end

local Lexer = {}
Lexer.__index = Lexer
function Lexer.new(src)
    return setmetatable({src=src, pos=1, len=#src, line=1, tokens={}}, Lexer)
end
function Lexer:peek(off) return self.src:sub(self.pos + (off or 0), self.pos + (off or 0)) end
function Lexer:advance(n)
    n = n or 1
    for _=1,n do
        if self.src:sub(self.pos,self.pos) == "\n" then self.line = self.line + 1 end
        self.pos = self.pos + 1
    end
end
function Lexer:add(t,v,line) self.tokens[#self.tokens+1] = {type=t, value=v, line=line or self.line} end

-- PATCHED: iterative (no per-character method frames) — prevents stack overflow
function Lexer:readString(q)
    local startLine = self.line
    self:advance()
    local buf, n = {}, 0
    local pos, src, len = self.pos, self.src, self.len
    while pos <= len do
        local c = src:sub(pos, pos)
        if c == q then
            self.pos = pos + 1
            self:add("string", table.concat(buf), startLine)
            return
        end
        if c == "\\" then
            pos = pos + 1
            local e = src:sub(pos, pos)
            if e == "n" then buf[n+1] = "\n"; pos = pos + 1
            elseif e == "t" then buf[n+1] = "\t"; pos = pos + 1
            elseif e == "r" then buf[n+1] = "\r"; pos = pos + 1
            elseif e == "\\" or e == "\"" or e == "'" then buf[n+1] = e; pos = pos + 1
            elseif e == "\n" then buf[n+1] = "\n"; pos = pos + 1; self.line = self.line + 1
            elseif e == "x" then
                pos = pos + 1
                buf[n+1] = string.char(tonumber(src:sub(pos, pos+1), 16) or 0)
                pos = pos + 2
            elseif e:match("%d") then
                local num = ""
                for _=1,3 do
                    local d = src:sub(pos, pos)
                    if d:match("%d") then num = num .. d; pos = pos + 1 else break end
                end
                buf[n+1] = string.char(tonumber(num) % 256)
            else buf[n+1] = e; pos = pos + 1 end
            n = n + 1
        else
            buf[n+1] = c; pos = pos + 1; n = n + 1
        end
    end
    error("unterminated string at line " .. startLine)
end

function Lexer:readLong()
    local startLine = self.line
    local eqs=0
    self:advance()
    while self:peek()=="=" do eqs=eqs+1; self:advance() end
    if self:peek() ~= "[" then error("bad long bracket at "..startLine) end
    self:advance()
    local close = "]"..string.rep("=",eqs).."]"
    if self:peek()=="\n" then self:advance() end
    local buf={}
    while self.pos <= self.len do
        if self.src:sub(self.pos, self.pos+#close-1) == close then
            self:advance(#close); self:add("string", table.concat(buf), startLine); return
        end
        buf[#buf+1] = self:peek(); self:advance()
    end
    error("unterminated long string")
end

function Lexer:readNumber()
    local start = self.pos
    if self:peek()=="0" and (self:peek(1)=="x" or self:peek(1)=="X") then
        self:advance(2)
        while self.pos <= self.len and self:peek():match("[%x%.pP%+%-]") do self:advance() end
    else
        while self.pos <= self.len do
            local c = self:peek()
            if c:match("[%d%.eE]") then self:advance()
            elseif (c=="+" or c=="-") and self.src:sub(self.pos-1,self.pos-1):match("[eE]") then self:advance()
            else break end
        end
    end
    self:add("number", tonumber(self.src:sub(start, self.pos-1)) or 0, self.line)
end

function Lexer:tokenize()
    while self.pos <= self.len do
        local c = self:peek()
        if c=="\n" or c==" " or c=="\t" or c=="\r" then self:advance()
        elseif c=="-" and self:peek(1)=="-" then
            self:advance(2)
            if self:peek()=="[" then
                local save = self.pos
                local eqs=0
                while self:peek()=="=" do eqs=eqs+1; self:advance() end
                if self:peek()=="[" then
                    self:advance()
                    local close="]"..string.rep("=",eqs).."]"
                    while self.pos<=self.len do
                        if self.src:sub(self.pos,self.pos+#close-1)==close then self:advance(#close); break end
                        self:advance()
                    end
                else
                    self.pos = save
                    while self.pos<=self.len and self:peek()~="\n" do self:advance() end
                end
            else
                while self.pos<=self.len and self:peek()~="\n" do self:advance() end
            end
        elseif c=="'" or c=="\"" then self:readString(c)
        elseif c=="[" and (self:peek(1)=="[" or self:peek(1)=="=") then
            local save = self.pos
            local eqs=0
            self:advance()
            while self:peek()=="=" do eqs=eqs+1; self:advance() end
            if self:peek()=="[" then self.pos = save; self:readLong()
            else self.pos = save; self:advance(); self:add("op","[", self.line) end
        elseif c:match("[0-9]") or (c=="." and self:peek(1):match("[0-9]")) then self:readNumber()
        elseif isalpha(c) then
            local s = self.pos
            while self.pos<=self.len and isalnum(self:peek()) do self:advance() end
            local w = self.src:sub(s,self.pos-1)
            if KEYWORDS[w] then self:add("kw",w) else self:add("name",w) end
        else
            local three = self.src:sub(self.pos,self.pos+2)
            local two = self.src:sub(self.pos,self.pos+1)
            if OPERATORS[three] then self:add("op",three); self:advance(3)
            elseif OPERATORS[two] then self:add("op",two); self:advance(2)
            elseif OPERATORS[c] then self:add("op",c); self:advance()
            else error(string.format("unexpected char %q at line %d", c, self.line)) end
        end
    end
    self:add("eof","<eof>")
    return self.tokens
end

--=====================================================================
-- SECTION 3: PARSER
--=====================================================================

local Parser = {}
Parser.__index = Parser

local binop_priority = {
    ["or"]={1,1}, ["and"]={2,2},
    ["<"]={3,3},[">"]={3,3},["<="]={3,3},[">="]={3,3},["~="]={3,3},["=="]={3,3},
    ["|"]={4,4}, ["~"]={5,5}, ["&"]={6,6},
    ["<<"]={7,7}, [">>"]={7,7},
    [".."]={9,8},
    ["+"]={10,10}, ["-"]={10,10},
    ["*"]={11,11}, ["/"]={11,11}, ["//"]={11,11}, ["%"]={11,11},
    ["^"]={14,13},
}
local unary_priority = 12

function Parser.new(tokens) return setmetatable({tokens=tokens, pos=1}, Parser) end
function Parser:peek(off) return self.tokens[self.pos + (off or 0)] end
function Parser:next() local t=self.tokens[self.pos]; self.pos=self.pos+1; return t end
function Parser:check(t, v)
    local tk = self:peek()
    if not tk or tk.type ~= t then return false end
    if v ~= nil and tk.value ~= v then return false end
    return true
end
function Parser:accept(t, v)
    if self:check(t,v) then return self:next() end
end
function Parser:expect(t, v)
    if self:check(t,v) then return self:next() end
    local tk = self:peek()
    error(string.format("expected %s%s got %s %q line %d", t, v and (" "..v) or "",
        tk and tk.type or "?", tk and tostring(tk.value) or "", tk and tk.line or 0))
end

local stmtEnd = {["end"]=true,["else"]=true,["elseif"]=true,["until"]=true,["eof"]=true}

function Parser:parseChunk()
    local body = {}
    while not self:check("eof") do
        local s = self:parseStatement()
        if s then body[#body+1] = s end
    end
    return {kind="Chunk", body=body}
end

function Parser:parseBlock(stops)
    local body = {}
    while true do
        local t = self:peek()
        if t.type=="eof" then break end
        if t.type=="kw" and stops[t.value] then break end
        if t.type=="kw" and t.value=="return" then
            body[#body+1] = self:parseReturn(); break
        end
        local s = self:parseStatement()
        if s then body[#body+1] = s end
    end
    return body
end

function Parser:parseStatement()
    local t = self:peek()
    if t.type=="op" and t.value==";" then self:next(); return nil end
    if t.type=="kw" then
        if t.value=="local" then return self:parseLocal() end
        if t.value=="if" then return self:parseIf() end
        if t.value=="while" then return self:parseWhile() end
        if t.value=="repeat" then return self:parseRepeat() end
        if t.value=="do" then
            self:next()
            local b = self:parseBlock({["end"]=true})
            self:expect("kw","end")
            return {kind="Do", body=b}
        end
        if t.value=="for" then return self:parseFor() end
        if t.value=="function" then return self:parseFunctionDecl() end
        if t.value=="break" then self:next(); return {kind="Break"} end
        if t.value=="continue" then self:next(); return {kind="Continue"} end
        if t.value=="goto" then
            self:next()
            return {kind="Goto", label=self:expect("name").value}
        end
        if t.value=="return" then return self:parseReturn() end
    end
    if t.type=="op" and t.value=="::" then
        self:next()
        local n = self:expect("name").value
        self:expect("op","::")
        return {kind="Label", name=n}
    end

    local expr = self:parseExpr()
    if self:check("op","=") or self:check("op",",") then
        local targets = {expr}
        while self:accept("op",",") do targets[#targets+1] = self:parseExpr() end
        self:expect("op","=")
        local exprs = {self:parseExpr()}
        while self:accept("op",",") do exprs[#exprs+1] = self:parseExpr() end
        for _,tg in ipairs(targets) do
            if tg.kind ~= "Name" and tg.kind ~= "Index" then
                error("invalid assignment target at line "..tostring(t.line))
            end
        end
        return {kind="Assign", targets=targets, exprs=exprs}
    end
    local compound = {["+="]="+",["-="]="-",["*="]="*",["/="]="/",["%="]="%",["^="]="^",["..="]=".."}
    local t2 = self:peek()
    if t2.type=="op" and compound[t2.value] then
        self:next()
        local rhs = self:parseExpr()
        return {kind="Assign", targets={expr},
                exprs={{kind="BinOp", op=compound[t2.value], l=expr, r=rhs}}}
    end
    if expr.kind=="CallExpr" or expr.kind=="MethodCall" then
        return {kind="ExprStat", expr=expr}
    end
    error("unexpected statement at line "..tostring(t.line))
end

function Parser:parseReturn()
    self:expect("kw","return")
    local exprs = {}
    if not (self:check("eof") or (self:peek().type=="kw" and stmtEnd[self:peek().value])
            or self:check("op",";")) then
        exprs[1] = self:parseExpr()
        while self:accept("op",",") do exprs[#exprs+1] = self:parseExpr() end
    end
    self:accept("op",";")
    return {kind="Return", exprs=exprs}
end

function Parser:parseLocal()
    self:expect("kw","local")
    if self:check("kw","function") then
        self:next()
        local n = self:expect("name").value
        local f = self:parseFunctionBody()
        return {kind="LocalFunction", name=n, func=f}
    end
    local names = {self:expect("name").value}
    while self:accept("op",",") do names[#names+1] = self:expect("name").value end
    local exprs = {}
    if self:accept("op","=") then
        exprs[1] = self:parseExpr()
        while self:accept("op",",") do exprs[#exprs+1] = self:parseExpr() end
    end
    return {kind="Local", names=names, exprs=exprs}
end

function Parser:parseIf()
    self:expect("kw","if")
    local clauses = {}
    local c = self:parseExpr()
    self:expect("kw","then")
    clauses[1] = {cond=c, body=self:parseBlock({["elseif"]=true,["else"]=true,["end"]=true})}
    while self:accept("kw","elseif") do
        local c2 = self:parseExpr()
        self:expect("kw","then")
        clauses[#clauses+1] = {cond=c2, body=self:parseBlock({["elseif"]=true,["else"]=true,["end"]=true})}
    end
    local orelse = nil
    if self:accept("kw","else") then orelse = self:parseBlock({["end"]=true}) end
    self:expect("kw","end")
    return {kind="If", clauses=clauses, orelse=orelse}
end

function Parser:parseWhile()
    self:expect("kw","while")
    local c = self:parseExpr()
    self:expect("kw","do")
    local b = self:parseBlock({["end"]=true})
    self:expect("kw","end")
    return {kind="While", cond=c, body=b}
end

function Parser:parseRepeat()
    self:expect("kw","repeat")
    local b = self:parseBlock({["until"]=true})
    self:expect("kw","until")
    return {kind="Repeat", body=b, cond=self:parseExpr()}
end

function Parser:parseFor()
    self:expect("kw","for")
    local first = self:expect("name").value
    if self:check("op","=") then
        self:next()
        local from = self:parseExpr()
        self:expect("op",",")
        local to = self:parseExpr()
        local step = nil
        if self:accept("op",",") then step = self:parseExpr() end
        self:expect("kw","do")
        local b = self:parseBlock({["end"]=true})
        self:expect("kw","end")
        return {kind="NumFor", var=first, from=from, to=to, step=step, body=b}
    end
    local names = {first}
    while self:accept("op",",") do names[#names+1] = self:expect("name").value end
    self:expect("kw","in")
    local exprs = {self:parseExpr()}
    while self:accept("op",",") do exprs[#exprs+1] = self:parseExpr() end
    self:expect("kw","do")
    local b = self:parseBlock({["end"]=true})
    self:expect("kw","end")
    return {kind="GenFor", names=names, exprs=exprs, body=b}
end

function Parser:parseFunctionDecl()
    self:expect("kw","function")
    local name = {kind="Name", name=self:expect("name").value}
    while self:check("op",".") do
        self:next()
        local fld = self:expect("name").value
        name = {kind="Index", obj=name, key={kind="String", v=fld}}
    end
    local method = false
    if self:accept("op",":") then
        method = true
        local fld = self:expect("name").value
        name = {kind="Index", obj=name, key={kind="String", v=fld}}
    end
    return {kind="FunctionDecl", name=name, func=self:parseFunctionBody(method)}
end

function Parser:parseFunctionBody(isMethod)
    self:expect("op","(")
    local params = {}
    if isMethod then params[#params+1] = "self" end
    local isVararg = false
    if not self:check("op",")") then
        repeat
            if self:check("op","...") then self:next(); isVararg = true; break end
            params[#params+1] = self:expect("name").value
        until not self:accept("op",",")
    end
    self:expect("op",")")
    local body = self:parseBlock({["end"]=true})
    self:expect("kw","end")
    return {kind="Function", params=params, isVararg=isVararg, body=body}
end

function Parser:parseExpr(limit)
    limit = limit or 0
    local e
    local t = self:peek()
    if (t.type=="op" and (t.value=="-" or t.value=="#" or t.value=="~"))
        or (t.type=="kw" and t.value=="not") then
        self:next()
        e = {kind="UnOp", op=t.value, e=self:parseExpr(unary_priority)}
    else
        e = self:parseSimpleExpr()
    end
    while true do
        local op = self:peek()
        local opv
        if op.type=="op" then opv = op.value
        elseif op.type=="kw" and (op.value=="and" or op.value=="or") then opv = op.value
        else break end
        local prio = binop_priority[opv]
        if not prio or prio[1] <= limit then break end
        self:next()
        e = {kind="BinOp", op=opv, l=e, r=self:parseExpr(prio[2])}
    end
    return e
end

function Parser:parseSimpleExpr()
    local t = self:peek()
    if t.type=="number" then self:next(); return {kind="Number", v=t.value} end
    if t.type=="string" then self:next(); return {kind="String", v=t.value} end
    if t.type=="kw" then
        if t.value=="nil" then self:next(); return {kind="Nil"} end
        if t.value=="true" then self:next(); return {kind="True"} end
        if t.value=="false" then self:next(); return {kind="False"} end
        if t.value=="function" then self:next(); return self:parseFunctionBody(false) end
    end
    if t.type=="op" and t.value=="..." then self:next(); return {kind="Vararg"} end
    if t.type=="op" and t.value=="{" then return self:parseTable() end
    if t.type=="op" and t.value=="(" then
        self:next()
        local e = self:parseExpr()
        self:expect("op",")")
        return {kind="Paren", e=e}
    end
    if t.type=="name" then
        self:next()
        local e = {kind="Name", name=t.value}
        while true do
            local s = self:peek()
            if s.type=="op" and s.value=="." then
                self:next()
                e = {kind="Index", obj=e, key={kind="String", v=self:expect("name").value}}
            elseif s.type=="op" and s.value=="[" then
                self:next()
                local k = self:parseExpr()
                self:expect("op","]")
                e = {kind="Index", obj=e, key=k}
            elseif s.type=="op" and s.value==":" then
                self:next()
                local m = self:expect("name").value
                e = {kind="MethodCall", obj=e, name=m, args=self:parseArgs()}
            elseif s.type=="op" and (s.value=="(" or s.value=="{") then
                e = {kind="CallExpr", fn=e, args=self:parseArgs()}
            elseif s.type=="string" then
                self:next()
                e = {kind="CallExpr", fn=e, args={{kind="String", v=s.value}}}
            else break end
        end
        return e
    end
    error(string.format("unexpected %s %q line %d", t.type, tostring(t.value), t.line or 0))
end

function Parser:parseArgs()
    local t = self:peek()
    if t.type=="string" then self:next(); return {{kind="String", v=t.value}} end
    if t.type=="op" and t.value=="{" then return {self:parseTable()} end
    if t.type=="op" and t.value=="(" then
        self:next()
        local args = {}
        if not self:check("op",")") then
            args[1] = self:parseExpr()
            while self:accept("op",",") do args[#args+1] = self:parseExpr() end
        end
        self:expect("op",")")
        return args
    end
    error("expected args at line "..tostring(t.line))
end

function Parser:parseTable()
    self:expect("op","{")
    local fields = {}
    while not self:check("op","}") do
        if self:check("op","[") then
            self:next()
            local k = self:parseExpr()
            self:expect("op","]")
            self:expect("op","=")
            fields[#fields+1] = {ftype="expr", k=k, v=self:parseExpr()}
        elseif self:check("name") and self:peek(1) and self:peek(1).type=="op" and self:peek(1).value=="=" then
            local k = self:next().value
            self:next()
            fields[#fields+1] = {ftype="named", k=k, v=self:parseExpr()}
        else
            fields[#fields+1] = {ftype="pos", v=self:parseExpr()}
        end
        if not (self:accept("op",",") or self:accept("op",";")) then break end
    end
    self:expect("op","}")
    return {kind="Table", fields=fields}
end

--=====================================================================
-- SECTION 4: MACRO REGISTRY + RESERVED CHECK
--=====================================================================

local RESERVED_PREFIX = "CFS"

local MACRO_FUNCS = {
    CFS_ENCSTR=true, CFS_STRENC=true,
    CFS_ENCBUF=true, CFS_BUFENC=true,
    CFS_ENCNUM=true,
    CFS_ENCFUNC=true, CFS_FUNCENC=true,
    CFS_CRASH=true,
    CFS_STACKALLOC=true,
    CFS_PRECHECK=true,
    CFS_REWRITE=true,
}
local MACRO_VALUES = { CFS_OBFUSCATED=true }
local MACRO_ATTRS  = { CFS_NO_VIRTUALIZE=true }

local ALL_KNOWN = {}
for k in pairs(MACRO_FUNCS) do ALL_KNOWN[k]=true end
for k in pairs(MACRO_VALUES) do ALL_KNOWN[k]=true end
for k in pairs(MACRO_ATTRS) do ALL_KNOWN[k]=true end

local function isConstantExpr(e)
    if not e then return false end
    local k = e.kind
    if k=="Number" or k=="String" or k=="True" or k=="False" or k=="Nil" then return true end
    if k=="Paren" then return isConstantExpr(e.e) end
    if k=="UnOp" and (e.op=="-" or e.op=="~") then return isConstantExpr(e.e) end
    if k=="BinOp" then return isConstantExpr(e.l) and isConstantExpr(e.r) end
    if k=="Table" then
        for _,fld in ipairs(e.fields) do
            if fld.ftype=="expr" and not isConstantExpr(fld.k) then return false end
            if not isConstantExpr(fld.v) then return false end
        end
        return true
    end
    return false
end

local function evalConst(e)
    local k = e.kind
    if k=="Number" then return e.v end
    if k=="String" then return e.v end
    if k=="True" then return true end
    if k=="False" then return false end
    if k=="Nil" then return nil end
    if k=="Paren" then return evalConst(e.e) end
    if k=="UnOp" then
        local v = evalConst(e.e)
        if e.op=="-" then return -v end
        if e.op=="~" then return -v-1 end
    end
    if k=="BinOp" then
        local l = evalConst(e.l); local r = evalConst(e.r)
        local op = e.op
        if op=="+" then return l+r elseif op=="-" then return l-r
        elseif op=="*" then return l*r elseif op=="/" then return l/r
        elseif op=="%" then return l%r elseif op=="^" then return l^r
        elseif op==".." then return tostring(l)..tostring(r)
        elseif op=="==" then return l==r elseif op=="~=" then return l~=r
        elseif op=="<" then return l<r elseif op=="<=" then return l<=r
        elseif op==">" then return l>r elseif op==">=" then return l>=r
        elseif op=="and" then return l and r elseif op=="or" then return l or r
        end
    end
    if k=="Table" then return {} end
    error("not a constant expression")
end

local function isHex64(s)
    if type(s) ~= "string" then return false end
    if #s == 66 and s:sub(1,1)=="{" and s:sub(-1)=="}" then s = s:sub(2,-2) end
    if #s ~= 64 then return false end
    return s:match("^[0-9a-fA-F]+$") ~= nil
end

local function check_reserved(ast)
    local function walk(node)
        if type(node) ~= "table" then return end
        if node.kind == "Name" then
            local n = node.name
            if n:sub(1,#RESERVED_PREFIX)==RESERVED_PREFIX and not ALL_KNOWN[n] then
                error(string.format("reserved identifier %q (CFS prefix) used outside a known macro/attribute", n))
            end
        end
        if node.kind == "CallExpr" and node.fn.kind == "Name" then
            local fn = node.fn.name
            if MACRO_VALUES[fn] then
                error(string.format("%s is a boolean value, not a function; cannot call it", fn))
            end
            if fn:sub(1,#RESERVED_PREFIX)==RESERVED_PREFIX and not MACRO_FUNCS[fn] then
                error(string.format("unknown CFS macro or attribute %q", fn))
            end
        end
        for k, v in pairs(node) do
            if k ~= "kind" and type(v) == "table" then
                if v.kind then walk(v)
                else
                    for _, x in ipairs(v) do
                        if type(x)=="table" then
                            if x.kind then walk(x)
                            elseif x.cond then
                                walk(x.cond)
                                if x.body then for _,b in ipairs(x.body) do walk(b) end end
                            end
                        end
                    end
                end
            end
        end
    end
    walk(ast)
end

--=====================================================================
-- SECTION 4b: JUNK CODE INJECTION (AST pass)
--=====================================================================

local Junk = {}

local function randIdent(rng)
    local letters = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ"
    local name = ""
    for _=1,rng:int(6,12) do
        local idx = rng:int(1, #letters)
        name = name .. letters:sub(idx, idx)
    end
    return "__" .. name
end

local function genJunk(rng, depth)
    local choice = rng:int(1, 5)
    if choice == 1 then
        return {kind="Local", names={randIdent(rng)}, exprs={{kind="Number", v=rng:int(1,9999)}}}
    elseif choice == 2 then
        return {kind="Local", names={randIdent(rng)},
                exprs={{kind="String", v=randIdent(rng)}}}
    elseif choice == 3 and depth < 2 then
        local inner = {}
        for _=1,rng:int(1,3) do inner[#inner+1] = genJunk(rng, depth+1) end
        return {kind="If",
                clauses={{cond={kind="False"}, body=inner}},
                orelse=nil}
    elseif choice == 4 and depth < 2 then
        local inner = {}
        for _=1,rng:int(1,2) do inner[#inner+1] = genJunk(rng, depth+1) end
        return {kind="While", cond={kind="False"}, body=inner}
    else
        local n = randIdent(rng)
        return {kind="Do", body={
            {kind="Local", names={n}, exprs={{kind="Number", v=0}}},
            {kind="Assign", targets={{kind="Name", name=n}},
             exprs={{kind="BinOp", op="+",
                     l={kind="Name", name=n},
                     r={kind="Number", v=rng:int(1,99)}}}},
        }}
    end
end

function Junk.inject(ast, rng, density)
    density = density or 1
    local processStmtList
    local walk

    processStmtList = function(list)
        if type(list) ~= "table" or #list == 0 then return end
        if type(list[1]) ~= "table" or not list[1].kind then return end
        local newList = {}
        for _, s in ipairs(list) do
            if rng:int(1, 10) <= density then
                newList[#newList+1] = genJunk(rng, 0)
            end
            newList[#newList+1] = s
        end
        for i = #list, 1, -1 do list[i] = nil end
        for i = 1, #newList do list[i] = newList[i] end
        for _, s in ipairs(list) do walk(s) end
    end

    walk = function(node)
        if type(node) ~= "table" or not node.kind then return end
        local k = node.kind
        if k == "If" then
            for _, clause in ipairs(node.clauses) do
                walk(clause.cond)
                processStmtList(clause.body)
            end
            if node.orelse then processStmtList(node.orelse) end
        elseif k == "While" or k == "Repeat" or k == "NumFor" or k == "GenFor" then
            if node.cond then walk(node.cond) end
            if node.from then walk(node.from) end
            if node.to then walk(node.to) end
            if node.step then walk(node.step) end
            if node.exprs then for _, e in ipairs(node.exprs) do walk(e) end end
            processStmtList(node.body)
        elseif k == "Do" then
            processStmtList(node.body)
        elseif k == "Function" then
            processStmtList(node.body)
        elseif k == "LocalFunction" or k == "FunctionDecl" then
            if node.func and node.func.body then processStmtList(node.func.body) end
        elseif k == "Local" or k == "Assign" or k == "Return" then
            if node.exprs then for _, e in ipairs(node.exprs) do walk(e) end end
            if node.targets then for _, t in ipairs(node.targets) do walk(t) end end
        elseif k == "ExprStat" then
            walk(node.expr)
        elseif k == "BinOp" or k == "UnOp" or k == "Paren" then
            if node.l then walk(node.l) end
            if node.r then walk(node.r) end
            if node.e then walk(node.e) end
        elseif k == "Index" then
            walk(node.obj)
            walk(node.key)
        elseif k == "CallExpr" then
            walk(node.fn)
            for _, a in ipairs(node.args) do walk(a) end
        elseif k == "MethodCall" then
            walk(node.obj)
            for _, a in ipairs(node.args) do walk(a) end
        elseif k == "Table" then
            for _, fld in ipairs(node.fields) do
                if fld.k then walk(fld.k) end
                walk(fld.v)
            end
        end
    end

    if ast.kind == "Chunk" then
        processStmtList(ast.body)
    else
        walk(ast)
    end
    return ast
end

--=====================================================================
-- SECTION 4c: CONTROL FLOW FLATTENING (AST pass)
--=====================================================================

local Flatten = {}

local function containsControl(stmts)
    for _, s in ipairs(stmts) do
        local k = s.kind
        if k=="Break" or k=="Continue" or k=="Return" or k=="Goto" or k=="Label" then return true end
        if k=="While" or k=="Repeat" or k=="NumFor" or k=="GenFor" then
            if containsControl(s.body) then return true end
        end
        if k=="If" then
            for _, c in ipairs(s.clauses) do
                if containsControl(c.body) then return true end
            end
            if s.orelse and containsControl(s.orelse) then return true end
        end
    end
    return false
end

local function flattenBody(rng, stmts)
    local out = {}
    local run = {}
    local function flushRun()
        if #run == 0 then return end
        if #run < 2 then
            for _, s in ipairs(run) do out[#out+1] = s end
            run = {}
            return
        end
        local stateVar = randIdent(rng)
        local stateInit = rng:int(100, 999)
        local stateAssigns = {}
        for i=1,#run do stateAssigns[i] = stateInit + i end
        local dispatch = {}
        dispatch[#dispatch+1] = {
            kind="Local", names={stateVar},
            exprs={{kind="Number", v=stateInit}}
        }
        local whileBody = {}
        for i, s in ipairs(run) do
            local body = {s}
            if i < #run then
                body[#body+1] = {kind="Assign", targets={{kind="Name", name=stateVar}},
                                 exprs={{kind="Number", v=stateAssigns[i+1]}}}
            else
                body[#body+1] = {kind="Break"}
            end
            whileBody[#whileBody+1] = {kind="If",
                clauses={{cond={kind="BinOp", op="==",
                                l={kind="Name", name=stateVar},
                                r={kind="Number", v=stateAssigns[i]}},
                          body=body}},
                orelse=nil}
        end
        dispatch[#dispatch+1] = {kind="While", cond={kind="True"}, body=whileBody}
        for _, s in ipairs(dispatch) do out[#out+1] = s end
        run = {}
    end
    for _, s in ipairs(stmts) do
        local k = s.kind
        if k=="LocalFunction" or k=="FunctionDecl"
           or k=="Break" or k=="Continue" or k=="Return" or k=="Goto" or k=="Label" then
            flushRun()
            out[#out+1] = s
        else
            run[#run+1] = s
        end
    end
    flushRun()
    return out
end

function Flatten.apply(ast, rng)
    local walk
    local processStmtList

    processStmtList = function(list)
        if type(list) ~= "table" or #list == 0 then return end
        if type(list[1]) ~= "table" or not list[1].kind then return end
        for _, s in ipairs(list) do walk(s) end
        if not containsControl(list) then
            local newList = flattenBody(rng, list)
            for i = #list, 1, -1 do list[i] = nil end
            for i = 1, #newList do list[i] = newList[i] end
            for _, s in ipairs(list) do walk(s) end
        end
    end

    walk = function(node)
        if type(node) ~= "table" or not node.kind then return end
        local k = node.kind
        if k == "If" then
            for _, clause in ipairs(node.clauses) do
                walk(clause.cond)
                processStmtList(clause.body)
            end
            if node.orelse then processStmtList(node.orelse) end
        elseif k == "While" or k == "Repeat" or k == "NumFor" or k == "GenFor" then
            if node.cond then walk(node.cond) end
            if node.from then walk(node.from) end
            if node.to then walk(node.to) end
            if node.step then walk(node.step) end
            if node.exprs then for _, e in ipairs(node.exprs) do walk(e) end end
            processStmtList(node.body)
        elseif k == "Do" then
            processStmtList(node.body)
        elseif k == "Function" then
            processStmtList(node.body)
        elseif k == "LocalFunction" or k == "FunctionDecl" then
            if node.func and node.func.body then processStmtList(node.func.body) end
        elseif k == "Local" or k == "Assign" or k == "Return" then
            if node.exprs then for _, e in ipairs(node.exprs) do walk(e) end end
            if node.targets then for _, t in ipairs(node.targets) do walk(t) end end
        elseif k == "ExprStat" then
            walk(node.expr)
        elseif k == "BinOp" or k == "UnOp" or k == "Paren" then
            if node.l then walk(node.l) end
            if node.r then walk(node.r) end
            if node.e then walk(node.e) end
        elseif k == "Index" then
            walk(node.obj)
            walk(node.key)
        elseif k == "CallExpr" then
            walk(node.fn)
            for _, a in ipairs(node.args) do walk(a) end
        elseif k == "MethodCall" then
            walk(node.obj)
            for _, a in ipairs(node.args) do walk(a) end
        elseif k == "Table" then
            for _, fld in ipairs(node.fields) do
                if fld.k then walk(fld.k) end
                walk(fld.v)
            end
        end
    end

    if ast.kind == "Chunk" then
        processStmtList(ast.body)
    else
        walk(ast)
    end
    return ast
end

--=====================================================================
-- SECTION 5: IR COMPILER
--=====================================================================

local ISA = {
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
    "VARARG","MORPH","DUMMY","CRASH",
    "TNEW","TGET","TSET","TLEN","TPUSH","TPOP",
}

local Compiler = {}
Compiler.__index = Compiler

function Compiler.new(rng)
    return setmetatable({rng=rng, functions={}, current=nil}, Compiler)
end

function Compiler:newFunc(params, isVararg)
    local f = {
        params=params or {}, isVararg=isVararg or false,
        regs=0, consts={}, constMap={}, code={},
        upvalues={}, upvalMap={},
        isNative=false,
        nparams=#(params or {}),
    }
    self.functions[#self.functions+1] = f
    return f
end

function Compiler:allocReg(f)
    f.regs = f.regs + 1
    return f.regs - 1
end

function Compiler:const(f, v)
    local key
    if type(v)=="number" then key = "n:"..string.format("%.17g", v)
    elseif type(v)=="string" then key = "s:"..v
    elseif type(v)=="boolean" then key = "b:"..tostring(v)
    elseif v==nil then key = "nil"
    else key = "?:"..tostring(v) end
    local idx = f.constMap[key]
    if idx then return idx end
    idx = #f.consts + 1
    f.consts[idx] = {type=type(v), v=v}
    f.constMap[key] = idx
    return idx
end

function Compiler:emit(f, op, ...)
    f.code[#f.code+1] = {op=op, args={...}}
    return #f.code
end

local function xorByteBuild(a, b)
    local r = 0
    local bit = 1
    for _ = 1, 8 do
        local aa = a % 2
        local bb = b % 2
        if aa ~= bb then r = r + bit end
        a = math.floor(a / 2)
        b = math.floor(b / 2)
        bit = bit * 2
    end
    return r
end

local function xorStrBuild(s, keyBytes)
    local out = {}
    local klen = #keyBytes
    for i = 1, #s do
        local k = keyBytes[((i-1) % klen) + 1]
        out[i] = string.char(xorByteBuild(s:byte(i), k))
    end
    return table.concat(out)
end

local function hexToBytes(hex)
    if #hex == 66 and hex:sub(1,1)=="{" then hex = hex:sub(2,-2) end
    local bytes = {}
    for i = 1, #hex, 2 do
        bytes[#bytes+1] = tonumber(hex:sub(i,i+1), 16)
    end
    return bytes
end

local function randomKeyBytes(rng, n)
    local b = {}
    for i=1,n do b[i] = rng:byte() end
    if #b == 0 then b[1] = 1 end
    return b
end

-- PATCHED: depth guard turns deep macro recursion into a clear error
function Compiler:expandMacro(f, e)
    self.macroDepth = (self.macroDepth or 0) + 1
    if self.macroDepth > 32 then
        self.macroDepth = self.macroDepth - 1
        error("CFS macro nesting too deep (max 32)")
    end
    local ok, result = pcall(self._expandMacroInner, self, f, e)
    self.macroDepth = self.macroDepth - 1
    if not ok then error(result, 0) end
    return result
end

function Compiler:_expandMacroInner(f, e)
    local fn = e.fn.kind == "Name" and e.fn.name or nil
    if not fn then return nil end

    if fn == "CFS_CRASH" then
        local r = self:allocReg(f)
        self:emit(f, "CRASH", r)
        self:emit(f, "LOADNIL", r)
        return r
    end

    if fn == "CFS_ENCSTR" or fn == "CFS_STRENC" then
        local args = e.args
        if #args < 1 or not isConstantExpr(args[1]) then
            error(fn..": argument 1 must be a compile-time constant string")
        end
        local plain = evalConst(args[1])
        if type(plain) ~= "string" then error(fn..": argument 1 must be a string") end
        local keyBytes
        if #args >= 2 then
            local k = evalConst(args[2])
            if type(k) == "string" and isHex64(k) then
                keyBytes = hexToBytes(k)
            elseif type(k) == "number" then
                keyBytes = {}
                local n = math.floor(k) % 2147483647
                if n < 0 then n = -n end
                for i=1,8 do
                    keyBytes[i] = n % 256
                    n = math.floor(n / 256)
                    if n == 0 then n = 1 end
                end
            else
                error(fn..": argument 2 must be a 64-char hex key or an integer")
            end
        else
            keyBytes = randomKeyBytes(self.rng, 8)
        end
        local encrypted = xorStrBuild(plain, keyBytes)
        local cryptR = self:allocReg(f)
        local ci = self:const(f, encrypted)
        self:emit(f, "LOADK", cryptR, ci)
        local ktblR = self:allocReg(f)
        self:emit(f, "NEWTABLE", ktblR)
        for i, b in ipairs(keyBytes) do
            local br = self:allocReg(f)
            local bi = self:const(f, b)
            self:emit(f, "LOADK", br, bi)
            local ir = self:allocReg(f)
            local ii = self:const(f, i)
            self:emit(f, "LOADK", ir, ii)
            self:emit(f, "SETTABLE", ktblR, ir, br)
        end
        local outR = self:allocReg(f)
        self:emit(f, "MORPH", outR, cryptR, ktblR)
        if #args >= 3 then
            local rkR = self:compileExpr(f, args[3])
            local cmpR = self:allocReg(f)
            local crashR = self:allocReg(f)
            self:emit(f, "EQ", cmpR, rkR, ktblR)
            local jt = self:emit(f, "JMPT", cmpR, 2)
            self:emit(f, "CRASH", crashR)
            f.code[jt].args[2] = 2
        end
        return outR
    end

    if fn == "CFS_ENCNUM" then
        if #e.args < 1 or not isConstantExpr(e.args[1]) then
            error(fn..": argument 1 must be a compile-time constant number")
        end
        local v = evalConst(e.args[1])
        if type(v) ~= "number" then error(fn..": argument 1 must be a number") end
        local isInt = (math.floor(v) == v) and (v == v)
        local key = self.rng:int(1, 2147483646)
        local enc
        if isInt then enc = v + key * 2
        else enc = v * -1 + key * 1.5 end
        local keyBytes = {}
        local n = key
        for i=1,4 do keyBytes[i] = n % 256; n = math.floor(n / 256) end
        local cryptR = self:allocReg(f)
        local ci = self:const(f, enc)
        self:emit(f, "LOADK", cryptR, ci)
        local ktblR = self:allocReg(f)
        self:emit(f, "NEWTABLE", ktblR)
        for i, b in ipairs(keyBytes) do
            local br = self:allocReg(f)
            local bi = self:const(f, b)
            self:emit(f, "LOADK", br, bi)
            local ir = self:allocReg(f)
            local ii = self:const(f, i)
            self:emit(f, "LOADK", ir, ii)
            self:emit(f, "SETTABLE", ktblR, ir, br)
        end
        local kindR = self:allocReg(f)
        local ki = self:const(f, isInt and 1 or 0)
        self:emit(f, "LOADK", kindR, ki)
        local outR = self:allocReg(f)
        self:emit(f, "MORPH", outR, cryptR, ktblR, 3)
        return outR
    end

    if fn == "CFS_ENCFUNC" or fn == "CFS_FUNCENC" then
        local args = e.args
        if #args < 3 then error(fn.." requires (constFunction, constEncKey, runtimeDecKey)") end
        if not isConstantExpr(args[1]) or args[1].kind ~= "Function" then
            error(fn..": argument 1 must be a constant function literal")
        end
        local keyHex = evalConst(args[2])
        if type(keyHex) ~= "string" or not isHex64(keyHex) then
            error(fn..": argument 2 must be a 64-char hex string")
        end
        if isConstantExpr(args[3]) then
            error(fn..": argument 3 (runtimeDecKey) must be a runtime variable, not a constant")
        end
        local fi = self:compileFunction(args[1])
        local rtR = self:compileExpr(f, args[3])
        local fnR = self:allocReg(f)
        self:emit(f, "CLOSURE", fnR, fi)
        local keyBytes = hexToBytes(keyHex)
        local ktblR = self:allocReg(f)
        self:emit(f, "NEWTABLE", ktblR)
        for i, b in ipairs(keyBytes) do
            local br = self:allocReg(f)
            local bi = self:const(f, b)
            self:emit(f, "LOADK", br, bi)
            local ir = self:allocReg(f)
            local ii = self:const(f, i)
            self:emit(f, "LOADK", ir, ii)
            self:emit(f, "SETTABLE", ktblR, ir, br)
        end
        local cmpR = self:allocReg(f)
        local crashR = self:allocReg(f)
        self:emit(f, "EQ", cmpR, rtR, ktblR)
        local jt = self:emit(f, "JMPT", cmpR, 2)
        self:emit(f, "CRASH", crashR)
        f.code[jt].args[2] = 2
        return fnR
    end

    if fn == "CFS_ENCBUF" or fn == "CFS_BUFENC" then
        if #e.args < 1 then error(fn.." requires a string") end
        if not isConstantExpr(e.args[1]) then error(fn..": argument must be constant") end
        return self:expandMacro(f, {kind="CallExpr",
            fn={kind="Name", name="CFS_ENCSTR"}, args=e.args})
    end

    if fn == "CFS_STACKALLOC" then
        local args = e.args
        if #args < 1 or not isConstantExpr(args[1]) then
            error(fn..": size must be a compile-time constant")
        end
        local size = evalConst(args[1])
        if type(size) ~= "number" or math.floor(size) ~= size or size < 1 then
            error(fn..": size must be a positive integer")
        end
        local base = 1
        if args[2] then
            local bv = evalConst(args[2])
            if bv == 0 then base = 0 end
        end
        local handle = self:allocReg(f)
        self:emit(f, "TNEW", handle, size, base)
        f.stackalloc = f.stackalloc or {}
        f.stackalloc[handle] = {size=size, base=base}
        return handle
    end

    if fn == "CFS_PRECHECK" then
        if #e.args < 2 then error(fn.." requires (checkFn, expectedKey)") end
        if e.args[1].kind ~= "Function" then
            error(fn..": argument 1 must be an anonymous function literal")
        end
        if #e.args[1].params > 0 then
            error(fn..": precheck function must take no parameters")
        end
        if not isConstantExpr(e.args[2]) then
            error(fn..": argument 2 must be a constant key")
        end
        local fi = self:compileFunction(e.args[1])
        local keyIdx = self:const(f, evalConst(e.args[2]))
        local r = self:allocReg(f)
        self:emit(f, "MORPH", r, fi, keyIdx, 1)
        return r
    end

    if fn == "CFS_REWRITE" then
        local expr = e.args[1]
        if not expr then error(fn..": requires an expression") end
        local preset, budget = "standard", "medium"
        if e.args[2] and e.args[2].kind=="Table" then
            for _, fld in ipairs(e.args[2].fields) do
                if fld.ftype=="named" then
                    local v = evalConst(fld.v)
                    if fld.k=="preset" then preset = v
                    elseif fld.k=="budget" then budget = v end
                end
            end
        end
        local inner = self:compileExpr(f, expr)
        local out = self:allocReg(f)
        local strengths = {fast=1, standard=3, strong=7, low=1, medium=3, high=9}
        local rounds = strengths[preset] or strengths[budget] or 3
        self:emit(f, "MORPH", out, inner, rounds, 2)
        return out
    end

    if fn == "CFS_NO_VIRTUALIZE" then
        local arg = e.args[1]
        if not arg then error(fn.." requires a function argument") end
        if arg.kind ~= "Function" then error(fn..": argument must be a function literal") end
        local fi = self:compileFunction(arg)
        self.functions[fi].isNative = true
        local r = self:allocReg(f)
        self:emit(f, "CLOSURE", r, fi)
        return r
    end

    return nil
end

function Compiler:compileExpr(f, e)
    local k = e.kind
    if k=="Nil" then
        local r = self:allocReg(f); self:emit(f,"LOADNIL",r); return r
    elseif k=="True" then
        local r = self:allocReg(f); self:emit(f,"LOADBOOL",r,true); return r
    elseif k=="False" then
        local r = self:allocReg(f); self:emit(f,"LOADBOOL",r,false); return r
    elseif k=="Number" then
        local r = self:allocReg(f); local ci=self:const(f,e.v); self:emit(f,"LOADK",r,ci); return r
    elseif k=="String" then
        local r = self:allocReg(f); local ci=self:const(f,e.v); self:emit(f,"LOADK",r,ci); return r
    elseif k=="Name" then
        if e.name == "CFS_OBFUSCATED" then
            local r = self:allocReg(f); self:emit(f,"LOADBOOL",r,true); return r
        end
        local r = self:allocReg(f); local ci=self:const(f,e.name); self:emit(f,"GETGLOBAL",r,ci); return r
    elseif k=="Paren" then
        return self:compileExpr(f, e.e)
    elseif k=="Vararg" then
        local r = self:allocReg(f); self:emit(f,"VARARG",r,1); return r
    elseif k=="UnOp" then
        local er = self:compileExpr(f, e.e)
        local r = self:allocReg(f)
        local opname = ({["-"]="UNM",["not"]="NOT",["#"]="LEN",["~"]="BNOT"})[e.op]
        self:emit(f, opname, r, er); return r
    elseif k=="BinOp" then
        if e.op=="and" or e.op=="or" then
            local lr = self:compileExpr(f, e.l)
            local r = self:allocReg(f)
            self:emit(f, "MOVE", r, lr)
            local skip = self:emit(f, e.op=="and" and "JMPF" or "JMPT", lr, 0)
            local rr = self:compileExpr(f, e.r)
            self:emit(f, "MOVE", r, rr)
            f.code[skip].args[2] = #f.code - skip
            return r
        end
        local opname = ({
            ["+"]="ADD",["-"]="SUB",["*"]="MUL",["/"]="DIV",["%"]="MOD",["^"]="POW",
            ["//"]="IDIV",[".."]="CONCAT",
            ["&"]="BAND",["|"]="BOR",["~"]="BXOR",["<<"]="SHL",[">>"]="SHR",
            ["=="]="EQ",["~="]="NE",["<"]="LT",["<="]="LE",[">"]="GT",[">="]="GE",
        })[e.op]
        local lr = self:compileExpr(f, e.l)
        local rr = self:compileExpr(f, e.r)
        local r = self:allocReg(f)
        self:emit(f, opname, r, lr, rr); return r
    elseif k=="Index" then
        local orr = self:compileExpr(f, e.obj)
        local kr = self:compileExpr(f, e.key)
        local r = self:allocReg(f)
        if f.stackalloc and f.stackalloc[orr] then
            self:emit(f, "TGET", r, orr, kr)
        else
            self:emit(f, "GETTABLE", r, orr, kr)
        end
        return r
    elseif k=="Table" then
        local r = self:allocReg(f); self:emit(f,"NEWTABLE",r)
        local pos = 0
        for _, fld in ipairs(e.fields) do
            if fld.ftype=="pos" then
                pos = pos + 1
                local vr = self:compileExpr(f, fld.v)
                local kr = self:allocReg(f); local ci=self:const(f,pos); self:emit(f,"LOADK",kr,ci)
                self:emit(f, "SETTABLE", r, kr, vr)
            elseif fld.ftype=="named" then
                local vr = self:compileExpr(f, fld.v)
                local kr = self:allocReg(f); local ci=self:const(f,fld.k); self:emit(f,"LOADK",kr,ci)
                self:emit(f, "SETTABLE", r, kr, vr)
            else
                local kr = self:compileExpr(f, fld.k)
                local vr = self:compileExpr(f, fld.v)
                self:emit(f, "SETTABLE", r, kr, vr)
            end
        end
        return r
    elseif k=="CallExpr" then
        local m = self:expandMacro(f, e)
        if m then return m end
        local base = f.regs
        self:compileExpr(f, e.fn)
        for _, a in ipairs(e.args) do self:compileExpr(f, a) end
        self:emit(f, "CALL", base, #e.args, 1)
        return base
    elseif k=="MethodCall" then
        local orr = self:compileExpr(f, e.obj)
        local base = f.regs
        local selfr = self:allocReg(f); self:emit(f,"MOVE",selfr,orr)
        local kr = self:allocReg(f); local ci=self:const(f,e.name); self:emit(f,"LOADK",kr,ci)
        local fnr = self:allocReg(f); self:emit(f,"GETTABLE",fnr,selfr,kr)
        for _, a in ipairs(e.args) do self:compileExpr(f, a) end
        self:emit(f, "CALL", fnr, #e.args + 1, 1)
        return fnr
    elseif k=="Function" then
        local fi = self:compileFunction(e)
        local r = self:allocReg(f); self:emit(f,"CLOSURE",r,fi); return r
    end
    error("cannot compile expression kind: "..tostring(k))
end

function Compiler:compileFunction(ast)
    local f = self:newFunc(ast.params, ast.isVararg)
    f.regs = #ast.params
    self:compileBlock(f, ast.body)
    if #f.code == 0 or f.code[#f.code].op ~= "RETURN" then
        self:emit(f, "RETURN", 0, 0)
    end
    return #self.functions
end

function Compiler:compileBlock(f, body)
    for _, s in ipairs(body) do self:compileStmt(f, s) end
end

function Compiler:pushLoop(f, startPC)
    f.loopStack = f.loopStack or {}
    f.loopStack[#f.loopStack+1] = {start=startPC, breaks={}, continues={}}
end
function Compiler:popLoop(f)
    local L = table.remove(f.loopStack)
    for _, pc in ipairs(L.breaks) do f.code[pc].args[1] = #f.code - pc end
    return L
end
function Compiler:doBreak(f)
    if not f.loopStack or #f.loopStack == 0 then error("break outside loop") end
    local L = f.loopStack[#f.loopStack]
    L.breaks[#L.breaks+1] = self:emit(f, "JMP", 0)
end
function Compiler:doContinue(f)
    if not f.loopStack or #f.loopStack == 0 then error("continue outside loop") end
    local L = f.loopStack[#f.loopStack]
    L.continues[#L.continues+1] = self:emit(f, "JMP", 0)
end

function Compiler:compileStmt(f, s)
    local k = s.kind
    if k=="Local" then
        for i, name in ipairs(s.names) do
            local r = self:allocReg(f)
            if s.exprs[i] then
                local er = self:compileExpr(f, s.exprs[i])
                self:emit(f, "MOVE", r, er)
            else
                self:emit(f, "LOADNIL", r)
            end
        end
    elseif k=="LocalFunction" then
        local r = self:allocReg(f)
        local fi = self:compileFunction(s.func)
        self:emit(f, "CLOSURE", r, fi)
    elseif k=="Assign" then
        for i, tgt in ipairs(s.targets) do
            local er = self:compileExpr(f, s.exprs[i] or {kind="Nil"})
            if tgt.kind=="Name" then
                local ci = self:const(f, tgt.name)
                self:emit(f, "SETGLOBAL", er, ci)
            else
                local orr = self:compileExpr(f, tgt.obj)
                local kr = self:compileExpr(f, tgt.key)
                if f.stackalloc and f.stackalloc[orr] then
                    self:emit(f, "TSET", orr, kr, er)
                else
                    self:emit(f, "SETTABLE", orr, kr, er)
                end
            end
        end
    elseif k=="ExprStat" then
        self:compileExpr(f, s.expr)
    elseif k=="Do" then
        self:compileBlock(f, s.body)
    elseif k=="Return" then
        if #s.exprs == 0 then
            self:emit(f, "RETURN", 0, 0)
        else
            local base = f.regs
            for _, e in ipairs(s.exprs) do self:compileExpr(f, e) end
            self:emit(f, "RETURN", base, #s.exprs)
        end
    elseif k=="If" then
        local endJumps = {}
        for i, clause in ipairs(s.clauses) do
            local condr = self:compileExpr(f, clause.cond)
            local jf = self:emit(f, "JMPF", condr, 0)
            self:compileBlock(f, clause.body)
            if i < #s.clauses or s.orelse then
                endJumps[#endJumps+1] = self:emit(f, "JMP", 0)
            end
            f.code[jf].args[2] = #f.code - jf
        end
        if s.orelse then self:compileBlock(f, s.orelse) end
        for _, j in ipairs(endJumps) do
            f.code[j].args[1] = #f.code - j
        end
    elseif k=="While" then
        local start = #f.code + 1
        self:pushLoop(f, start)
        local condr = self:compileExpr(f, s.cond)
        local jf = self:emit(f, "JMPF", condr, 0)
        self:compileBlock(f, s.body)
        self:emit(f, "JMP", start - #f.code - 1)
        f.code[jf].args[2] = #f.code - jf
        local L = self:popLoop(f)
        for _, pc in ipairs(L.continues) do f.code[pc].args[1] = start - pc - 1 end
    elseif k=="Repeat" then
        local start = #f.code + 1
        self:pushLoop(f, start)
        self:compileBlock(f, s.body)
        local condr = self:compileExpr(f, s.cond)
        local jf = self:emit(f, "JMPF", condr, 0)
        f.code[jf].args[2] = start - jf - 1
        local L = self:popLoop(f)
        for _, pc in ipairs(L.continues) do f.code[pc].args[1] = start - pc - 1 end
    elseif k=="NumFor" then
        local varR = self:allocReg(f)
        local fromR = self:compileExpr(f, s.from)
        self:emit(f, "MOVE", varR, fromR)
        local toR = self:compileExpr(f, s.to)
        local stepR
        if s.step then stepR = self:compileExpr(f, s.step)
        else stepR = self:allocReg(f); self:emit(f, "LOADK", stepR, self:const(f, 1)) end
        local start = #f.code + 1
        self:pushLoop(f, start)
        local condR = self:allocReg(f)
        self:emit(f, "LE", condR, varR, toR)
        local jf = self:emit(f, "JMPF", condR, 0)
        self:compileBlock(f, s.body)
        local addR = self:allocReg(f)
        self:emit(f, "ADD", addR, varR, stepR)
        self:emit(f, "MOVE", varR, addR)
        self:emit(f, "JMP", start - (#f.code + 1))
        f.code[jf].args[2] = #f.code - jf
        local L = self:popLoop(f)
        for _, pc in ipairs(L.continues) do f.code[pc].args[1] = (start) - pc - 1 end
    elseif k=="GenFor" then
        local iterR = self:allocReg(f)
        local tblR = self:allocReg(f)
        local ctlR = self:allocReg(f)
        local e1 = self:compileExpr(f, s.exprs[1] or {kind="Nil"})
        self:emit(f, "MOVE", iterR, e1)
        if s.exprs[2] then
            local e2 = self:compileExpr(f, s.exprs[2])
            self:emit(f, "MOVE", tblR, e2)
        else self:emit(f, "LOADNIL", tblR) end
        if s.exprs[3] then
            local e3 = self:compileExpr(f, s.exprs[3])
            self:emit(f, "MOVE", ctlR, e3)
        else self:emit(f, "LOADNIL", ctlR) end
        local start = #f.code + 1
        self:pushLoop(f, start)
        local base = f.regs
        local b1 = self:allocReg(f); self:emit(f,"MOVE",b1,iterR)
        local b2 = self:allocReg(f); self:emit(f,"MOVE",b2,tblR)
        local b3 = self:allocReg(f); self:emit(f,"MOVE",b3,ctlR)
        local nres = #s.names
        self:emit(f, "CALL", base, 2, nres)
        for i, name in ipairs(s.names) do
            local r = self:allocReg(f)
            self:emit(f, "MOVE", r, base + i - 1)
        end
        local firstR = base
        local nilR = self:allocReg(f); self:emit(f,"LOADNIL",nilR)
        local cmpR = self:allocReg(f); self:emit(f,"EQ",cmpR,firstR,nilR)
        local jt = self:emit(f, "JMPT", cmpR, 0)
        self:compileBlock(f, s.body)
        self:emit(f, "MOVE", ctlR, firstR)
        self:emit(f, "JMP", start - (#f.code + 1))
        f.code[jt].args[2] = #f.code - jt
        local L = self:popLoop(f)
        for _, pc in ipairs(L.continues) do f.code[pc].args[1] = start - pc - 1 end
    elseif k=="Break" then
        self:doBreak(f)
    elseif k=="Continue" then
        self:doContinue(f)
    elseif k=="FunctionDecl" then
        local fi = self:compileFunction(s.func)
        if s.name.kind=="Name" then
            local r = self:allocReg(f)
            self:emit(f, "CLOSURE", r, fi)
            local ci = self:const(f, s.name.name)
            self:emit(f, "SETGLOBAL", r, ci)
        else
            local orr = self:compileExpr(f, s.name.obj)
            local kr = self:compileExpr(f, s.name.key)
            local r = self:allocReg(f)
            self:emit(f, "CLOSURE", r, fi)
            self:emit(f, "SETTABLE", orr, kr, r)
        end
    elseif k=="Goto" then
        local pc = self:emit(f, "JMP", 0)
        f.gotos = f.gotos or {}
        f.gotos[#f.gotos+1] = {pc=pc, label=s.label}
    elseif k=="Label" then
        f.labels = f.labels or {}
        f.labels[s.name] = #f.code + 1
    end
end

local function resolveLabels(f)
    if f.gotos and f.labels then
        for _, g in ipairs(f.gotos) do
            local target = f.labels[g.label]
            if target then f.code[g.pc].args[1] = target - g.pc end
        end
    end
end

--=====================================================================
-- SECTION 6: ENCRYPTION LAYER
--=====================================================================

local Encrypt = {}

local function serializeConst(c)
    if c.type=="number" then
        if math.floor(c.v) == c.v and math.abs(c.v) < 2^31 then
            return "N" .. string.format("%d", c.v)
        else
            return "D" .. string.format("%.17g", c.v)
        end
    elseif c.type=="string" then
        return "S" .. c.v
    elseif c.type=="boolean" then
        return "B" .. (c.v and "1" or "0")
    elseif c.v == nil then
        return "Z"
    end
    return "?" .. tostring(c.v)
end

local function serializeFunc(f, opcodeMap)
    local parts = {}
    parts[#parts+1] = string.format("P%d;V%d;R%d;N%d", #f.params, f.isVararg and 1 or 0, f.regs, f.isNative and 1 or 0)
    local consts = {}
    for i, c in ipairs(f.consts) do consts[i] = serializeConst(c) end
    parts[#parts+1] = "K" .. table.concat(consts, "\1")
    local code = {}
    for i, ins in ipairs(f.code) do
        local op = opcodeMap[ins.op]
        local argStr = {}
        for j, a in ipairs(ins.args) do argStr[j] = tostring(a) end
        code[i] = op .. ":" .. table.concat(argStr, ",")
    end
    parts[#parts+1] = "C" .. table.concat(code, "\2")
    return table.concat(parts, "\3")
end

local function xorByte(a, b)
    local r = 0
    local bit = 1
    for _ = 1, 8 do
        local aa = a % 2
        local bb = b % 2
        if aa ~= bb then r = r + bit end
        a = math.floor(a / 2)
        b = math.floor(b / 2)
        bit = bit * 2
    end
    return r
end

local function xorBytes(data, key)
    local out = {}
    local klen = #key
    for i = 1, #data do
        out[i] = string.char(xorByte(data:byte(i), key:byte(((i-1) % klen) + 1)))
    end
    return table.concat(out)
end

local function make_sbox(rng)
    local s = {}
    for i = 0, 255 do s[i] = i end
    rng:shuffle(s)
    return s
end

local function apply_sbox(s, data)
    local out = {}
    for i = 1, #data do out[i] = string.char(s[data:byte(i)]) end
    return table.concat(out)
end

local function apply_rot(data, rot)
    local out = {}
    for i = 1, #data do
        local b = data:byte(i)
        local r = ((b * 2^rot) % 256) + math.floor(b / 2^(8-rot))
        out[i] = string.char(r % 256)
    end
    return table.concat(out)
end

local function checksum(data)
    local s = 0
    for i = 1, #data do
        s = (s * 31 + data:byte(i)) % 4294967291
    end
    return s
end

function Encrypt.blob(plain, rng)
    local key = {}
    for i = 1, 16 do key[i] = string.char(rng:byte()) end
    key = table.concat(key)
    local sbox = make_sbox(rng)
    local data = xorBytes(plain, key)
    data = apply_sbox(sbox, data)
    data = apply_rot(data, 3)
    local out = {}
    for i = 1, #data do
        out[i] = string.char(xorByte(data:byte(i), i % 256))
    end
    data = table.concat(out)
    local sum = checksum(plain)
    return data, key, sbox, sum
end

--=====================================================================
-- SECTION 7: VM EMITTER
--=====================================================================

local function emitByteString(s)
    local parts = {}
    for i = 1, #s do parts[i] = string.format("\\%d", s:byte(i)) end
    return '"' .. table.concat(parts) .. '"'
end

local function genLoader(rng, encryptedBlob, key, sbox, opcodeMap, preset, target, mainFi, integritySum)
    local nameFor = {}
    for name, idx in pairs(opcodeMap) do nameFor[idx] = name end

    local dispatchOrder = {}
    for k in pairs(nameFor) do dispatchOrder[#dispatchOrder+1] = k end
    rng:shuffle(dispatchOrder)

    local sboxLit = {}
    for i = 0, 255 do sboxLit[i+1] = tostring(sbox[i]) end
    local sboxStr = "{" .. table.concat(sboxLit, ",") .. "}"

    local keyLit = {}
    for i = 1, #key do keyLit[i] = tostring(key:byte(i)) end
    local keyStr = "{" .. table.concat(keyLit, ",") .. "}"

    local L = {}
    L[#L+1] = "-- crustfuscated "..(preset or "standard")
    L[#L+1] = "local unpack = table.unpack or unpack"
    L[#L+1] = "local __cf = {}"
    L[#L+1] = "do"
    L[#L+1] = "  local SBOX="..sboxStr
    L[#L+1] = "  local KEY="..keyStr
    L[#L+1] = "  local BLOB="..emitByteString(encryptedBlob)
    L[#L+1] = "  local INTEGRITY="..tostring(integritySum)
    L[#L+1] = "  local function unxor(b,k) local r=0 local bit=1 for _=1,8 do local aa=b%2 local bb=k%2 if aa~=bb then r=r+bit end b=math.floor(b/2) k=math.floor(k/2) bit=bit*2 end return r end"
    L[#L+1] = "  local function unrot(b,r) return (b % 2^r) * 2^(8-r) + math.floor(b/2^r) end"
    L[#L+1] = "  local function invsbox(b) for i=0,255 do if SBOX[i+1]==b then return i end end return b end"
    L[#L+1] = "  local d={}"
    L[#L+1] = "  for i=1,#BLOB do d[i]=BLOB:byte(i) end"
    L[#L+1] = "  for i=1,#d do d[i]=unxor(d[i],(i-1)%256) end"
    L[#L+1] = "  for i=1,#d do d[i]=unrot(d[i],3) end"
    L[#L+1] = "  for i=1,#d do d[i]=invsbox(d[i]) end"
    L[#L+1] = "  local klen=#KEY"
    L[#L+1] = "  for i=1,#d do d[i]=unxor(d[i],KEY[((i-1)%klen)+1]) end"
    L[#L+1] = "  local plain='' for i=1,#d do plain=plain..string.char(d[i]) end"
    L[#L+1] = "  local sum=0 for i=1,#plain do sum=(sum*31+plain:byte(i))%4294967291 end"
    L[#L+1] = "  if sum ~= INTEGRITY then error('crustfuscate: tamper detected') end"
    L[#L+1] = "  __cf.plain=plain"
    L[#L+1] = "end"

    L[#L+1] = "local __funcs = {}"
    L[#L+1] = "do"
    L[#L+1] = "  local plain=__cf.plain"
    L[#L+1] = "  local fi=1"
    L[#L+1] = "  while true do"
    L[#L+1] = "    local s=string.find(plain,'\\4',fi,true)"
    L[#L+1] = "    local chunk"
    L[#L+1] = "    if s then chunk=plain:sub(fi,s-1); fi=s+1 else chunk=plain:sub(fi); fi=nil end"
    L[#L+1] = "    if #chunk>0 then"
    L[#L+1] = "      local header, constsStr, codeStr = chunk:match('([^\\3]*)\\3K([^\\3]*)\\3C(.*)$')"
    L[#L+1] = "      local nparams, vararg, regs, native = header:match('P(%d+);V(%d);R(%d+);N(%d+)')"
    L[#L+1] = "      nparams=tonumber(nparams); vararg=tonumber(vararg)==1; regs=tonumber(regs); native=tonumber(native)==1"
    L[#L+1] = "      local consts={}"
    L[#L+1] = "      if #constsStr>0 then"
    L[#L+1] = "        local i=1"
    L[#L+1] = "        while true do"
    L[#L+1] = "          local e=string.find(constsStr,'\\1',i,true)"
    L[#L+1] = "          local c"
    L[#L+1] = "          if e then c=constsStr:sub(i,e-1); i=e+1 else c=constsStr:sub(i); i=nil end"
    L[#L+1] = "          if #c>0 then"
    L[#L+1] = "            local t=c:sub(1,1); local v=c:sub(2)"
    L[#L+1] = "            if t=='N' then consts[#consts+1]=tonumber(v)"
    L[#L+1] = "            elseif t=='D' then consts[#consts+1]=tonumber(v)"
    L[#L+1] = "            elseif t=='S' then consts[#consts+1]=v"
    L[#L+1] = "            elseif t=='B' then consts[#consts+1]=(v=='1')"
    L[#L+1] = "            else consts[#consts+1]=nil end"
    L[#L+1] = "          end"
    L[#L+1] = "          if not i then break end"
    L[#L+1] = "        end"
    L[#L+1] = "      end"
    L[#L+1] = "      local code={}"
    L[#L+1] = "      if #codeStr>0 then"
    L[#L+1] = "        local i=1"
    L[#L+1] = "        while true do"
    L[#L+1] = "          local e=string.find(codeStr,'\\2',i,true)"
    L[#L+1] = "          local c"
    L[#L+1] = "          if e then c=codeStr:sub(i,e-1); i=e+1 else c=codeStr:sub(i); i=nil end"
    L[#L+1] = "          if #c>0 then"
    L[#L+1] = "            local opStr,argStr = c:match('([^:]+):(.*)')"
    L[#L+1] = "            local args={}"
    L[#L+1] = "            if #argStr>0 then"
    L[#L+1] = "              local j=1"
    L[#L+1] = "              while true do"
    L[#L+1] = "                local p=string.find(argStr,',',j,true)"
    L[#L+1] = "                local a"
    L[#L+1] = "                if p then a=argStr:sub(j,p-1); j=p+1 else a=argStr:sub(j); j=nil end"
    L[#L+1] = "                local n=tonumber(a)"
    L[#L+1] = "                if n then args[#args+1]=n else args[#args+1]=a end"
    L[#L+1] = "                if not j then break end"
    L[#L+1] = "              end"
    L[#L+1] = "            end"
    L[#L+1] = "            code[#code+1]={op=tonumber(opStr), args=args}"
    L[#L+1] = "          end"
    L[#L+1] = "          if not i then break end"
    L[#L+1] = "        end"
    L[#L+1] = "      end"
    L[#L+1] = "      __funcs[#__funcs+1]={nparams=nparams, vararg=vararg, regs=regs, native=native, consts=consts, code=code}"
    L[#L+1] = "    end"
    L[#L+1] = "    if not fi then break end"
    L[#L+1] = "  end"
    L[#L+1] = "end"

    L[#L+1] = "local function __verify()"
    L[#L+1] = "  local h=0"
    L[#L+1] = "  for i,F in ipairs(__funcs) do"
    L[#L+1] = "    h=(h*31 + F.regs + F.nparams + #F.code) % 4294967291"
    L[#L+1] = "    for j,ins in ipairs(F.code) do h=(h*31 + ins.op) % 4294967291 end"
    L[#L+1] = "  end"
    L[#L+1] = "  if h ~= INTEGRITY % 4294967291 then"
    L[#L+1] = "    error('crustfuscate: integrity failure')"
    L[#L+1] = "  end"
    L[#L+1] = "end"
    L[#L+1] = "pcall(__verify)"

    L[#L+1] = [[
local function unpackHelper(t, i, j)
  if i == nil then i = 1 end
  if j == nil then j = #t end
  local out = {}
  for k = i, j do out[#out+1] = t[k] end
  return unpack(out)
end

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

local function callFunc(fi, ...)
  local F = __funcs[fi]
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
  local code = F.code
  local stackallocs = {}
  local _ENV = _ENV or _G
  while pc <= #code do
    local ins = code[pc]
    local op = ins.op
    local a = ins.args
]]

    L[#L+1] = "    if false then"
    for _, idx in ipairs(dispatchOrder) do
        local name = nameFor[idx]
        L[#L+1] = string.format("    elseif op == %d then", idx)
        local h = {}
        if name == "LOADK" then h = {"R[a[1]+1] = K[a[2]+1]"}
        elseif name == "LOADNIL" then h = {"R[a[1]+1] = nil"}
        elseif name == "LOADBOOL" then h = {"R[a[1]+1] = a[2]"}
        elseif name == "MOVE" then h = {"R[a[1]+1] = R[a[2]+1]"}
        elseif name == "ADD" then h = {"R[a[1]+1] = R[a[2]+1] + R[a[3]+1]"}
        elseif name == "SUB" then h = {"R[a[1]+1] = R[a[2]+1] - R[a[3]+1]"}
        elseif name == "MUL" then h = {"R[a[1]+1] = R[a[2]+1] * R[a[3]+1]"}
        elseif name == "DIV" then h = {"R[a[1]+1] = R[a[2]+1] / R[a[3]+1]"}
        elseif name == "MOD" then h = {"R[a[1]+1] = R[a[2]+1] % R[a[3]+1]"}
        elseif name == "POW" then h = {"R[a[1]+1] = R[a[2]+1] ^ R[a[3]+1]"}
        elseif name == "IDIV" then h = {"R[a[1]+1] = math.floor(R[a[2]+1] / R[a[3]+1])"}
        elseif name == "BAND" then h = {"R[a[1]+1] = R[a[2]+1]"}
        elseif name == "BOR" then h = {"R[a[1]+1] = R[a[2]+1]"}
        elseif name == "BXOR" then h = {"R[a[1]+1] = 0"}
        elseif name == "SHL" then h = {"R[a[1]+1] = R[a[2]+1] * 2^R[a[3]+1]"}
        elseif name == "SHR" then h = {"R[a[1]+1] = math.floor(R[a[2]+1] / 2^R[a[3]+1])"}
        elseif name == "UNM" then h = {"R[a[1]+1] = -R[a[2]+1]"}
        elseif name == "NOT" then h = {"R[a[1]+1] = not R[a[2]+1]"}
        elseif name == "LEN" then h = {"R[a[1]+1] = #R[a[2]+1]"}
        elseif name == "BNOT" then h = {"R[a[1]+1] = -R[a[2]+1]-1"}
        elseif name == "CONCAT" then h = {"R[a[1]+1] = tostring(R[a[2]+1])..tostring(R[a[3]+1])"}
        elseif name == "EQ" then h = {"R[a[1]+1] = (R[a[2]+1] == R[a[3]+1])"}
        elseif name == "NE" then h = {"R[a[1]+1] = (R[a[2]+1] ~= R[a[3]+1])"}
        elseif name == "LT" then h = {"R[a[1]+1] = (R[a[2]+1] < R[a[3]+1])"}
        elseif name == "LE" then h = {"R[a[1]+1] = (R[a[2]+1] <= R[a[3]+1])"}
        elseif name == "GT" then h = {"R[a[1]+1] = (R[a[2]+1] > R[a[3]+1])"}
        elseif name == "GE" then h = {"R[a[1]+1] = (R[a[2]+1] >= R[a[3]+1])"}
        elseif name == "JMP" then h = {"pc = pc + a[1]"}
        elseif name == "JMPT" then h = {"if R[a[1]+1] then pc = pc + a[2] end"}
        elseif name == "JMPF" then h = {"if not R[a[1]+1] then pc = pc + a[2] end"}
        elseif name == "CALL" then
            h = {
                "local base=a[1]+1",
                "local nargs2=a[2]",
                "local nres=a[3]",
                "local fn=R[base]",
                "local results={fn(unpack(R, base+1, base+nargs2))}",
                "for k=1,nres do if results[k]~=nil then R[base+k-1]=results[k] end end",
            }
        elseif name == "RETURN" then
            h = {
                "local base=a[1]+1",
                "local n=a[2]",
                "if n==0 then return end",
                "return unpack(R, base, base+n-1)",
            }
        elseif name == "NEWTABLE" then h = {"R[a[1]+1] = {}"}
        elseif name == "GETTABLE" then h = {"R[a[1]+1] = R[a[2]+1][R[a[3]+1]]"}
        elseif name == "SETTABLE" then h = {"R[a[1]+1][R[a[2]+1]] = R[a[3]+1]"}
        elseif name == "GETGLOBAL" then h = {"do local nm=K[a[2]+1] if _ENV then R[a[1]+1]=_ENV[nm] else R[a[1]+1]=_G[nm] end end"}
        elseif name == "SETGLOBAL" then h = {"do local nm=K[a[2]+1] if _ENV then _ENV[nm]=R[a[1]+1] else _G[nm]=R[a[1]+1] end end"}
        elseif name == "GETUPVAL" then h = {"R[a[1]+1] = nil"}
        elseif name == "SETUPVAL" then h = {"-- noop"}
        elseif name == "CLOSURE" then h = {"R[a[1]+1] = function(...) return callFunc(a[2], ...) end"}
        elseif name == "VARARG" then
            h = {"local n=a[2]", "for k=1,n do R[a[1]+k] = va[k] end"}
        elseif name == "MORPH" then
            h = {
                "if a[4]==1 then",
                "  local ok,res=pcall(function() return callFunc(a[2]) end)",
                "  if not ok or res~=K[a[3]+1] then error('crustfuscate: precheck failed') end",
                "  R[a[1]+1]=res",
                "elseif a[4]==2 then",
                "  R[a[1]+1]=R[a[2]+1]",
                "elseif a[4]==3 then",
                "  local kt=a[3]",
                "  R[a[1]+1]=morphEval(R[a[2]+1], kt, 3)",
                "else",
                "  local kt=a[3]",
                "  if type(kt)=='number' then kt={kt} end",
                "  R[a[1]+1]=morphEval(R[a[2]+1], kt, 1)",
                "end",
            }
        elseif name == "DUMMY" then h = {"-- dummy"}
        elseif name == "CRASH" then h = {"error('crustfuscate: crash')"}
        elseif name == "TNEW" then
            h = {
                "local sz=a[2]",
                "local base=(a[3]==0) and 0 or 1",
                "local arr={}",
                "for k=base,base+sz-1 do arr[k]=nil end",
                "stackallocs[a[1]+1]={arr=arr, base=base, size=sz}",
                "R[a[1]+1]=stackallocs[a[1]+1]",
            }
        elseif name == "TGET" then
            h = {"local h=stackallocs[a[2]+1]", "R[a[1]+1]=h.arr[R[a[3]+1]]"}
        elseif name == "TSET" then
            h = {"local h=stackallocs[a[1]+1]", "h.arr[R[a[2]+1]]=R[a[3]+1]"}
        elseif name == "TLEN" then
            h = {"local h=stackallocs[a[2]+1]", "R[a[1]+1]=h.size"}
        elseif name == "TPUSH" then
            h = {"local h=stackallocs[a[1]+1]", "h.size=h.size+1",
                 "h.arr[h.base+h.size-1]=R[a[2]+1]"}
        elseif name == "TPOP" then
            h = {"local h=stackallocs[a[1]+1]",
                 "R[a[2]+1]=h.arr[h.base+h.size-1]",
                 "h.arr[h.base+h.size-1]=nil",
                 "h.size=h.size-1"}
        end
        for _, line in ipairs(h) do L[#L+1] = line end
    end
    L[#L+1] = "    end"
    L[#L+1] = "    pc = pc + 1"
    L[#L+1] = "  end"
    L[#L+1] = "end"
    L[#L+1] = string.format("return callFunc(%d)", mainFi)
    L[#L+1] = "end"

    return table.concat(L, "\n")
end

--=====================================================================
-- SECTION 8: BUILDER
--=====================================================================

local Builder = {}

function Builder.build(source, opts)
    opts = opts or {}
    local preset = opts.preset or "standard"
    local target = opts.target or "lua51"
    local seed = opts.seed

    -- Guard: refuse to re-obfuscate output (prevents stack overflow on paste-back)
    if type(source) == "string"
       and source:find("-- crustfuscated", 1, true)
       and source:find("local __cf", 1, true) then
        error("input already looks obfuscated; refusing to re-obfuscate")
    end

    local rng = make_rng(seed)

    local tokens = Lexer.new(source):tokenize()
    local ast = Parser.new(tokens):parseChunk()
    check_reserved(ast)

    local density = ({fast=0, standard=2, strong=4, max=7})[preset] or 2
    if density > 0 then
        Junk.inject(ast, rng, density)
    end
    if preset == "strong" or preset == "max" or preset == "standard" then
        Flatten.apply(ast, rng)
    end

    local compiler = Compiler.new(rng)
    local mainFi = compiler:compileFunction(ast)

    for _, f in ipairs(compiler.functions) do resolveLabels(f) end

    local opcodeMap = {}
    local used = {}
    for _, name in ipairs(ISA) do
        local idx
        repeat idx = rng:int(10, 250) until not used[idx]
        used[idx] = true
        opcodeMap[name] = idx
    end

    local fnParts = {}
    for _, f in ipairs(compiler.functions) do
        fnParts[#fnParts+1] = serializeFunc(f, opcodeMap)
    end
    local plain = table.concat(fnParts, "\4")

    local blob, key, sbox, sum = Encrypt.blob(plain, rng)

    return genLoader(rng, blob, key, sbox, opcodeMap, preset, target, mainFi, sum)
end

--=====================================================================
-- SECTION 9: CLI
--=====================================================================

local function cli(args)
    local opts = {target="lua51", preset="standard", output="out.lua", verbose=false}
    local i = 1
    while i <= #args do
        local a = args[i]
        if a=="--input" or a=="-i" then i=i+1; opts.input=args[i]
        elseif a=="--output" or a=="-o" then i=i+1; opts.output=args[i]
        elseif a=="--target" or a=="-t" then i=i+1; opts.target=args[i]
        elseif a=="--preset" or a=="-p" then i=i+1; opts.preset=args[i]
        elseif a=="--seed" or a=="-s" then i=i+1; opts.seed=tonumber(args[i])
        elseif a=="--verbose" or a=="-v" then opts.verbose=true
        elseif a=="--help" or a=="-h" then
            print("Crustfuscate v1.1")
            print("Usage: crustfuscate.lua --input file.lua [--output out.lua] [--target lua51|lua54|luau] [--preset fast|standard|strong|max] [--seed N]")
            return
        else error("unknown arg: "..tostring(a)) end
        i = i + 1
    end
    if not opts.input then error("--input required") end
    local f = assert(io.open(opts.input, "rb"))
    local src = f:read("*a"); f:close()
    local out = Builder.build(src, opts)
    local of = assert(io.open(opts.output, "wb"))
    of:write(out); of:close()
    if opts.verbose then
        print(string.format("[crustfuscate] %s -> %s | %d bytes", opts.input, opts.output, #out))
    end
end

if arg and arg[0] and (arg[0]:match("crustfuscate") or #arg > 0) then
    cli(arg)
end

Crustfuscate.build = Builder.build
Crustfuscate.version = "1.1"
return Crustfuscate
