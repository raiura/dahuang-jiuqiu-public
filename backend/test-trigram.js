const HD=require('./services/hexagramDeriver');
var kan=[{position:'chu6'},{position:'9er'},{position:'6san'},{position:'6si'},{position:'95'},{position:'shang6'}];
console.log('kan heatLeak:',JSON.stringify(HD.getHeatLeak(kan)));
console.log('kan coldShell:',JSON.stringify(HD.getColdShell(kan)));
var qian=[{position:'chu9'},{position:'9er'},{position:'9san'},{position:'9si'},{position:'95'},{position:'shang9'}];
console.log('qian heatLeak:',JSON.stringify(HD.getHeatLeak(qian)));
console.log('qian coldShell:',JSON.stringify(HD.getColdShell(qian)));
