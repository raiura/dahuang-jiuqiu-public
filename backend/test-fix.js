const HD=require('./services/hexagramDeriver');

// 全阴爻 → coldShell应找到初六·足/踵，heatLeak应无处泄露
var allYin=[{position:'\u521d\u516d'},{position:'\u516d\u4e8c'},{position:'\u516d\u4e09'},{position:'\u516d\u56db'},{position:'\u516d\u4e94'},{position:'\u4e0a\u516d'}];
console.log('全阴爻 coldShell:',JSON.stringify(HD.getColdShell(allYin)));
console.log('全阴爻 heatLeak:',JSON.stringify(HD.getHeatLeak(allYin)));

// 纯阳爻 → heatLeak应找到初九·足/踵，coldShell应无
var allYang=[{position:'\u521d\u4e5d'},{position:'\u4e5d\u4e8c'},{position:'\u4e5d\u4e09'},{position:'\u4e5d\u56db'},{position:'\u4e5d\u4e94'},{position:'\u4e0a\u4e5d'}];
console.log('纯阳爻 heatLeak:',JSON.stringify(HD.getHeatLeak(allYang)));
console.log('纯阳爻 coldShell:',JSON.stringify(HD.getColdShell(allYang)));

// 混合爻 → 找到第一个阳爻和第一个阴爻
var mixed=[{position:'\u521d\u516d'},{position:'\u4e5d\u4e8c'},{position:'\u516d\u4e09'},{position:'\u516d\u56db'},{position:'\u4e5d\u4e94'},{position:'\u4e0a\u516d'}];
console.log('混合 heatLeak:',JSON.stringify(HD.getHeatLeak(mixed)));
console.log('混合 coldShell:',JSON.stringify(HD.getColdShell(mixed)));
