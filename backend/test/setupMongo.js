const { MongoMemoryServer } = require('mongodb-memory-server');
const mongoose = require('mongoose');

let mongod;

module.exports = {
  async connect() {
    mongod = await MongoMemoryServer.create();
  const uri = mongod.getUri();
  // mongodb-memory-server + mongoose v7+ don't need legacy connect flags
  await mongoose.connect(uri);
  },
  async closeDatabase() {
    await mongoose.connection.dropDatabase();
    await mongoose.connection.close();
    if (mongod) await mongod.stop();
  },
  async clearDatabase() {
    const collections = mongoose.connection.collections;
    for (const key in collections) {
      const collection = collections[key];
      await collection.deleteMany();
    }
  }
};
