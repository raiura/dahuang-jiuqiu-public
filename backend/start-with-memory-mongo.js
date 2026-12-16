/**
 * 使用 mongodb-memory-server 启动后端（联调专用）
 */

const { MongoMemoryServer } = require('mongodb-memory-server');

(async () => {
    const mongod = await MongoMemoryServer.create();
    const uri = mongod.getUri();
    console.log('[MemoryMongo] URI:', uri);

    process.env.MONGODB_URI = uri;
    process.env.PORT = process.env.PORT || '3000';

    // 启动后端服务器
    require('./server.js');

    // 优雅关闭
    process.on('SIGINT', async () => {
        console.log('\n[MemoryMongo] 关闭内存数据库...');
        await mongod.stop();
        process.exit(0);
    });
})();
