const HD=require('./services/hexagramDeriver');
var s=[{position:'\u521d\u516d'},{position:'\u516d\u4e8c'},{position:'\u516d\u4e09'},{position:'\u516d\u56db'},{position:'\u516d\u4e94'},{position:'\u4e0a\u516d'}];
console.log('yin:',s.find(y=>y.position&&y.position.startsWith('\u516d')));
console.log('coldShell:',JSON.stringify(HD.getColdShell(s)));
