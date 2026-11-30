(function (root, factory) {
  const api = factory(typeof module !== "undefined" && module.exports ? {  } : {  });
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else {
    root.CrustfuscateFeatures = root.CrustfuscateFeatures || {};
    root.CrustfuscateFeatures.rng = api;
  }
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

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
  // 
  return { makeRng };
});