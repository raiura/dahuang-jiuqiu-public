#!/usr/bin/env node
const path = require('path');
const { startPortable, stopPortable } = require('../lib/portable-launcher');
function arg(name, fallback) { const i = process.argv.indexOf(name); return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback; }
async function main() {
  const root = path.resolve(arg('--root', path.resolve(__dirname, '../..')));
  if (process.argv.includes('--stop')) {
    const result = await stopPortable({ root });
    console.log(JSON.stringify({ ...result, ready: false }));
    return;
  }
  const result = await startPortable({ root, port: arg('--port', null), mongoPort: arg('--mongo-port', null), mongo: process.argv.includes('--mongo'), noBrowser: process.argv.includes('--no-browser') });
  console.log(JSON.stringify({ ...result, ready: true }));
}
main().catch(error => { console.error(`[Portable] ${error.message}`); process.exitCode = 1; });
