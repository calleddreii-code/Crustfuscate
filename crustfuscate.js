/* Crustfuscate — JS port of the Lua obfuscator engine (v2.3.3)
 * API:
 *   Crustfuscate.build(source, { target, preset, seed }) -> string (obfuscated Lua)
 *   Crustfuscate.version
 */
(function (root) {
  "use strict";

  const builder = typeof module !== "undefined" && module.exports
    ? require("./features/builder.js")
    : root.CrustfuscateFeatures.builder;
  const Crustfuscate = { build: builder.build, parse: builder.parse, version: "2.3.3" };

  if (typeof module !== "undefined" && module.exports) module.exports = Crustfuscate;
  else root.Crustfuscate = Crustfuscate;
})(typeof self !== "undefined" ? self : this);
