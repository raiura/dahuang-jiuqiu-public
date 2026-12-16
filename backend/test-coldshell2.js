const HD=require('./services/hexagramDeriver');
var s=[{position:'chu6'},{position:'6er'},{position:'6san'},{position:'6si'},{position:'6wu'},{position:'shang6'}];
console.log('find yin:',s.find(y=>y.position&&y.position.startsWith('6')));
var yin=s.find(y=>y.position&&y.position.startsWith('6'));
console.log('posKey:',yin.position.charAt(0));
console.log('YAO map:',require('./services/hexagramDeriver').toString().slice(0,500));
