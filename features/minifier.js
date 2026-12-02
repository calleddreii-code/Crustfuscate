(function (root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else {
    root.CrustfuscateFeatures = root.CrustfuscateFeatures || {};
    root.CrustfuscateFeatures.minifier = api;
  }
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  function longBracketAt(source, position) {
    if (source.charAt(position) !== "[") return null;
    let cursor = position + 1;
    while (source.charAt(cursor) === "=") cursor++;
    if (source.charAt(cursor) !== "[") return null;
    const equals = cursor - position - 1;
    return { bodyStart: cursor + 1, close: "]" + "=".repeat(equals) + "]" };
  }

  function minifyLua(source) {
    if (typeof source !== "string") throw new TypeError("Lua source must be a string");

    let output = "";
    let position = 0;
    let pendingSpace = false;
    if (source.indexOf("-- Crustfuscate ") === 0 ||
        source.indexOf("-- [[ Obfuscated using Crustfuscate ") === 0) {
      const newline = source.indexOf("\n");
      if (newline < 0) return source.trim();
      output = source.slice(0, newline).trimEnd() + "\n";
      position = newline + 1;
    }

    function append(value) {
      if (pendingSpace && output.length > 0 && !output.endsWith("\n")) output += " ";
      pendingSpace = false;
      output += value;
    }

    while (position < source.length) {
      const c = source.charAt(position);
      if (/\s/.test(c)) {
        pendingSpace = true;
        position++;
        continue;
      }

      if (c === "-" && source.charAt(position + 1) === "-") {
        const bracket = longBracketAt(source, position + 2);
        if (bracket) {
          const end = source.indexOf(bracket.close, bracket.bodyStart);
          if (end < 0) throw new Error("unterminated Lua long comment");
          position = end + bracket.close.length;
        } else {
          while (position < source.length && source.charAt(position) !== "\n") position++;
        }
        pendingSpace = true;
        continue;
      }

      if (c === "'" || c === "\"") {
        const quote = c;
        const start = position++;
        let closed = false;
        while (position < source.length) {
          const current = source.charAt(position++);
          if (current === "\\") position++;
          else if (current === quote) {
            closed = true;
            break;
          }
        }
        if (!closed) throw new Error("unterminated Lua string");
        append(source.slice(start, position));
        continue;
      }

      if (c === "[") {
        const bracket = longBracketAt(source, position);
        if (bracket) {
          const end = source.indexOf(bracket.close, bracket.bodyStart);
          if (end < 0) throw new Error("unterminated Lua long string");
          const after = end + bracket.close.length;
          append(source.slice(position, after));
          position = after;
          continue;
        }
      }

      append(c);
      position++;
    }

    return output.trimEnd();
  }

  return { minifyLua };
});
