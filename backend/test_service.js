const mongoose = require('mongoose');
const SaveStateService = require('./services/saveStateService');

async function test() {
  await mongoose.connect('mongodb://localhost:27017/galgame');
  
  const saveId = 'mem_1778977402140_9661';
  const charId = 'char_1778505118223';
  
  const state = await SaveStateService.getCharacterState(saveId, charId);
  console.log('State:', state);
  
  await mongoose.disconnect();
}

test().catch(console.error);
