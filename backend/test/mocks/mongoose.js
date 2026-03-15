// Lightweight mongoose mock for unit tests
const jestMock = (() => {
  try { return jest; } catch (e) { return { fn: () => () => {} }; }
})();

const ObjectId = (id) => id || 'mocked-object-id';

function Schema(def, opts) {
  this.definition = def;
  this.options = opts || {};
}

// Provide Schema.Types shape expected by models
Schema.Types = {
  ObjectId,
  Mixed: Object
};

// No-op index function used in model definitions
Schema.prototype.index = function() { return; };

const models = new Map();

function createInMemoryModel(name) {
  const store = [];
  const stub = function(doc) { Object.assign(this, doc || {}); };
  stub.schema = null;

  stub._store = store;

  stub.create = jestMock.fn().mockImplementation(async (doc) => {
    const record = Object.assign({}, doc, { _id: ObjectId() });
    store.push(record);
    return record;
  });

  stub.find = jestMock.fn().mockImplementation(async (query = {}) => {
    if (!query || Object.keys(query).length === 0) return store.slice();
    // simple matcher: match properties equal
    return store.filter(item => Object.keys(query).every(k => item[k] === query[k]));
  });

  stub.findOne = jestMock.fn().mockImplementation(async (query = {}) => {
    return (await stub.find(query))[0] || null;
  });

  stub.findById = jestMock.fn().mockImplementation(async (id) => store.find(x => x._id === id) || null);

  stub.deleteMany = jestMock.fn().mockImplementation(async (query = {}) => {
    if (!query || Object.keys(query).length === 0) {
      const deleted = store.length;
      store.length = 0;
      return { deletedCount: deleted };
    }
    const before = store.length;
    for (let i = store.length - 1; i >= 0; i--) {
      const item = store[i];
      if (Object.keys(query).every(k => item[k] === query[k])) store.splice(i, 1);
    }
    return { deletedCount: before - store.length };
  });

  stub.updateOne = jestMock.fn().mockResolvedValue({ nModified: 0 });

  return stub;
}

function model(name, schema) {
  if (!models.has(name)) {
    const m = createInMemoryModel(name);
    m.schema = schema;
    models.set(name, m);
  }
  return models.get(name);
}

module.exports = {
  Schema,
  model,
  Types: { ObjectId },
  connect: jestMock.fn().mockResolvedValue(true),
  disconnect: jestMock.fn().mockResolvedValue(true),
  connection: {
    close: jestMock.fn().mockResolvedValue(true),
    on: jestMock.fn()
  },
  set: jestMock.fn()
};
