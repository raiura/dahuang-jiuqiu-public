const mongoose = require('mongoose');

async function check() {
  await mongoose.connect('mongodb://localhost:27017/galgame');
  const saves = mongoose.connection.collection('usersaves');
  const save = await saves.findOne({ _id: 'mem_1778977402140_9661' });
  const states = save?.data?.characterStates || {};
  console.log('存档 A characterStates keys:', Object.keys(states));
  for (const [k, v] of Object.entries(states)) {
    const hexName = typeof v.acquiredHexagram === 'object' ? v.acquiredHexagram?.name : v.acquiredHexagram;
    console.log(`  ${k}: acquiredHexagram=${hexName}, yaoHistory=${v.yaoHistory?.length}`);
  }
  await mongoose.disconnect();
}

check().catch(console.error);
