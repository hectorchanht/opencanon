/* OpenCanon repo/shell helpers — shared by the write surface (step 6/7) and the promote surface (step 8),
 * so neither carries its own copy. Node-only, read-only: nothing here writes.
 */
'use strict';
var fs = require('fs');
var path = require('path');

// The nearest enclosing git work tree of dir, or null (walks up looking for .git).
function gitRoot(dir) {
  for (var d = dir; ; d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, '.git'))) return d;
    if (path.dirname(d) === d) return null;
  }
}

// Single-quote a string for a POSIX shell, so the owner can paste a line as-is (newlines included).
function shq(t) { return "'" + String(t).replace(/'/g, "'\\''") + "'"; }

module.exports = { gitRoot: gitRoot, shq: shq };
