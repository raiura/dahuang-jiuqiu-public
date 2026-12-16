const fs=require('fs');
var code=fs.readFileSync('public/js/settings/character-v2-editor.js','utf-8');
var fn=code.match(/function deriveDefaultSixYao[\\s\\S]*?^function /m)[0];
console.log(fn.slice(0,fn.length-10));
