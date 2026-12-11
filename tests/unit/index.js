'use strict';
// Entry point for `node --test tests/unit` (Node 22 resolves a directory
// argument as a module, i.e. this file). Loads every *.test.js here.
// Running the files directly also works: node --test tests/unit/*.test.js
const fs = require('node:fs');
const path = require('node:path');
fs.readdirSync(__dirname).filter(f => f.endsWith('.test.js')).sort()
  .forEach(f => require(path.join(__dirname, f)));
