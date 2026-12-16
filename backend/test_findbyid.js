const mongoose = require('mongoose');
const UserSave = require('./models/userSave');

async function test() {
  await mongoose.connect('mongodb://localhost:27017/galgame');
  
  const saveId = 'mem_1778977402140_9661';
  
  // 测试 findById
  const byId = await UserSave.findById(saveId);
  console.log('findById result:', byId ? 'found' : 'not found');
  
  // 测试 findOne
  const byOne = await UserSave.findOne({ _id: saveId });
  console.log('findOne result:', byOne ? 'found' : 'not found');
  
  // 测试 lean
  const byLean = await UserSave.findById(saveId).lean();
  console.log('findById.lean result:', byLean ? 'found' : 'not found');
  
  await mongoose.disconnect();
}

test().catch(console.error);
