const HD=require('./services/hexagramDeriver');
const s=[{position:'chu6'},{position:'6er'},{position:'6san'},{position:'6si'},{position:'6wu'},{position:'shang6'}];
console.log('heatLeak:',JSON.stringify(HD.getHeatLeak(s)));
console.log('coldShell:',JSON.stringify(HD.getColdShell(s)));
