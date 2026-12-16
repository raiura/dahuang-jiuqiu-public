const mongoose = require('mongoose');

async function main() {
  await mongoose.connect('mongodb://127.0.0.1:27017/galgame');

  // 先加载 game 和 calendar 模型
  require('./models/game');
  require('./models/CalendarConfig');

  // 使用已有的 UserSave 模型
  let UserSave;
  try {
    UserSave = mongoose.model('UserSave');
  } catch (e) {
    UserSave = require('./models/UserSave');
  }

  const TimeEngine = require('./services/timeEngine');

  // 恢复存档
  await UserSave.findOneAndUpdate(
    { _id: 'mem_1779381010434_5589' },
    { 'data.worldState.celestial.composite.hexagram': '无妄' }
  );

  const save = await UserSave.findById('mem_1779381010434_5589');
  console.log('初始 gameTime:', JSON.stringify(save.data.worldState.gameTime));
  console.log('初始 celestial:', save.data.worldState.celestial?.composite?.hexagram);

  save.data.gameId = save.gameId;
  const result = await TimeEngine.advance(save.data, 1);

  console.log('推进后返回 celestial:', result.celestial?.composite?.hexagram);
  console.log('推进后 save.data.worldState.celestial:', save.data.worldState.celestial?.composite?.hexagram);

  // 模拟 dialogueService 的保存逻辑
  const worldState = save.data.worldState;
  const newGameTime = result.gameTime;
  console.log('worldState 引用 celestial (保存前):', worldState.celestial?.composite?.hexagram);

  await UserSave.findOneAndUpdate(
    { _id: 'mem_1779381010434_5589' },
    { data: { ...save.data, worldState: { ...worldState, gameTime: newGameTime } } }
  );

  const save2 = await UserSave.findById('mem_1779381010434_5589').lean();
  console.log('保存后 gameTime:', JSON.stringify(save2.data.worldState.gameTime));
  console.log('保存后 celestial:', save2.data.worldState.celestial?.composite?.hexagram);

  await mongoose.disconnect();
}

main().catch(e => {
  console.error(e);
  process.exit(1);
});
