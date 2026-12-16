const HD=require('./services/hexagramDeriver');
var kan=[{position:'\u521d\u516d'},{position:'\u4e5d\u4e8c'},{position:'\u516d\u4e09'},{position:'\u516d\u56db'},{position:'\u4e5d\u4e94'},{position:'\u4e0a\u516d'}];
console.log('kan heatLeak:',JSON.stringify(HD.getHeatLeak(kan)));
console.log('kan coldShell:',JSON.stringify(HD.getColdShell(kan)));
var qian=[{position:'\u521d\u4e5d'},{position:'\u4e5d\u4e8c'},{position:'\u4e5d\u4e09'},{position:'\u4e5d\u56db'},{position:'\u4e5d\u4e94'},{position:'\u4e0a\u4e5d'}];
console.log('qian heatLeak:',JSON.stringify(HD.getHeatLeak(qian)));
console.log('qian coldShell:',JSON.stringify(HD.getColdShell(qian)));
