const mongoose = require('mongoose');

async function testIsolation() {
  await mongoose.connect('mongodb://localhost:27017/galgame');
  const saves = mongoose.connection.collection('usersaves');
  
  const charId = 'char_1778505118223';
  
  // 1. 修改存档 A 的角色状态
  const saveA = await saves.findOne({ _id: 'mem_1778977402140_9661' });
  const statesA = saveA.data?.characterStates || {};
  
  statesA[charId] = {
    ...statesA[charId],
    acquiredHexagram: { name: '坤', symbol: '☷', changedAt: new Date(), triggerBeadId: 'test_bead_001' },
    yaoHistory: [{
      fromHexagram: '乾',
      toHexagram: '坤',
      changedYao: [1, 2],
      trigger: 'highEmotion',
      beadId: 'test_bead_001',
      timestamp: new Date()
    }],
    dialogueCount: 5
  };
  
  await saves.updateOne(
    { _id: 'mem_1778977402140_9661' },
    { $set: { 'data.characterStates': statesA } }
  );
  
  console.log('存档 A: 角色后天状态已更新');
  
  // 2. 读取存档 A 的状态
  const updatedA = await saves.findOne({ _id: 'mem_1778977402140_9661' });
  const stateA = updatedA.data?.characterStates?.[charId];
  const hexNameA = typeof stateA?.acquiredHexagram === 'object' ? stateA.acquiredHexagram?.name : stateA?.acquiredHexagram;
  console.log('存档 A 后天状态:', hexNameA, '爻历史:', stateA?.yaoHistory?.length);
  
  // 3. 读取存档 B 的状态
  const saveB = await saves.findOne({ _id: 'mem_1778981895370_9071' });
  const stateB = saveB.data?.characterStates?.[charId];
  const hexNameB = typeof stateB?.acquiredHexagram === 'object' ? stateB.acquiredHexagram?.name : stateB?.acquiredHexagram;
  console.log('存档 B 后天状态:', hexNameB || '(空)', '爻历史:', stateB?.yaoHistory?.length || 0);
  
  // 4. 验证隔离
  const isolated = hexNameA === '坤' && !hexNameB;
  console.log('\n' + (isolated ? '存档隔离验证通过' : '存档隔离验证失败'));
  
  await mongoose.disconnect();
}

testIsolation().catch(err => {
  console.error('测试失败:', err);
  process.exit(1);
});
