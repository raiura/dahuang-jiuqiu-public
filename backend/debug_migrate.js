const mongoose = require('mongoose');
async function main() {
  await mongoose.connect('mongodb://127.0.0.1:27017/galgame');
  const { Character } = require('./models');
  const { HexagramDeriver } = require('./services/hexagramDeriver');
  const id = 'mem_1778841591639_4146';
  const char = await Character.findById(id);
  console.log('before characterId:', char.characterId);
  console.log('before op:', JSON.stringify(char.observationProtocol, null, 2));
  char.characterId = String(char._id);
  char.observationProtocol = HexagramDeriver.deriveObservationProtocol(char.congenital);
  console.log('derived op:', JSON.stringify(char.observationProtocol, null, 2));
  try {
    await char.save();
    console.log('saved ok');
  } catch (err) {
    console.error('save error:', err);
    if (err.errors) {
      for (const [k, v] of Object.entries(err.errors)) {
        console.error('field error:', k, v.message);
      }
    }
  }
  await mongoose.disconnect();
}
main().catch(e => { console.error(e); process.exit(1); });
