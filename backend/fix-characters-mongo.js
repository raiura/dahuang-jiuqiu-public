const { MongoClient } = require('mongodb');

async function fix() {
  const client = new MongoClient('mongodb://127.0.0.1:27017/galgame');
  await client.connect();
  const db = client.db('galgame');
  const chars = await db.collection('characters').find({}).toArray();
  console.log('Found', chars.length, 'characters');
  for (const char of chars) {
    const rel = char.relationship || { favor: 50, trust: 50, mood: '平静' };
    const update = {
      initialState: { ...rel },
      favor: rel.favor,
      trust: rel.trust,
      mood: rel.mood,
      color: char.visual?.color || char._legacy?.color || '#8a6d3b',
      image: char.visual?.avatar || char._legacy?.image || '',
      enabled: char.activation?.enabled ?? char._legacy?.enabled ?? true,
      keys: char.activation?.keys || char._legacy?.keys || [],
      priority: char.activation?.priority ?? char._legacy?.priority ?? 100
    };
    const result = await db.collection('characters').updateOne({ _id: char._id }, { '$set': update });
    console.log('Updated:', char.name, '->', result.modifiedCount, 'modified');
    
    const updated = await db.collection('characters').findOne({ _id: char._id });
    console.log('  Verify initialState:', JSON.stringify(updated.initialState));
    console.log('  Verify favor:', updated.favor);
  }
  await client.close();
  console.log('Done!');
}

fix().catch(e => console.error(e));
