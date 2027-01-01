// Packed after sql.js in a private scope. Database paths are virtual device keys.
const p = globalThis.__petasos;
const ready = initSqlJs();
const files = p.persistentMap('sqlite');
const connections = new Map();

class NativeDatabase {
  constructor(path, options = {}, data) {
    if (options.useNewConnection || options.enableChangeListener) {
      throw new Error('ExpoSQLite: separate connections and change listeners are unsupported');
    }
    this.path = path;
    this.data = data;
    this.statements = new Set();
  }
  async initAsync() {
    const SQL = await ready;
    const memory = this.path === ':memory:';
    let entry = memory ? null : connections.get(this.path);
    if (!entry) {
      const saved = memory ? null : files.get(this.path);
      const bytes = saved || this.data;
      entry = {db: new SQL.Database(bytes && new Uint8Array(bytes)), users: 0};
      if (!memory) connections.set(this.path, entry);
    }
    entry.users++;
    this.entry = entry;
  }
  get db() {
    if (!this.entry) throw new Error('Database is closed');
    return this.entry.db;
  }
  async execAsync(sql) { this.db.exec(sql); }
  async prepareAsync(statement, sql) {
    statement.cursor = this.db.prepare(sql);
    this.statements.add(statement);
    return statement;
  }
  async closeAsync() {
    const db = this.db;
    for (const statement of this.statements) statement.release(this);
    if (this.entry.users === 1) {
      // export() invalidates prepared statements, so only snapshot on final close.
      if (this.path !== ':memory:') {
        files.set(this.path, Array.from(db.export()));
        connections.delete(this.path);
      }
      db.close();
    }
    this.entry.users--;
    this.entry = null;
  }
}

class NativeStatement {
  async runAsync(database, values, blobs, array) {
    const params = Object.assign(array ? [] : Object.create(null), values);
    for (const key of Object.keys(blobs)) params[key] = new Uint8Array(blobs[key]);
    this.params = params;
    this.cursor.bind(params);
    this.done = false;
    const firstRowValues = this.next();
    const [[lastInsertRowId, changes]] = database.db.exec('SELECT last_insert_rowid(), changes()')[0].values;
    return {firstRowValues, lastInsertRowId, changes};
  }
  next() {
    // Stepping after SQLITE_DONE would restart the statement, including writes.
    if (!this.done && this.cursor.step()) return this.cursor.get();
    this.done = true;
    return null;
  }
  async stepAsync() { return this.next(); }
  async getAllAsync() {
    const rows = [];
    for (let row = this.next(); row; row = this.next()) rows.push(row);
    return rows;
  }
  async resetAsync() {
    this.cursor.bind(this.params);
    this.done = false;
  }
  async getColumnNamesAsync() { return this.cursor.getColumnNames(); }
  release(database) {
    if (database.statements.delete(this)) this.cursor.free();
  }
  async finalizeAsync(database) { this.release(database); }
}

p.expoModule('ExpoSQLite', {
  NativeDatabase, NativeStatement,
  defaultDatabaseDirectory: 'file:///SQLite',
  bundledExtensions: {},
  async ensureDatabasePathExistsAsync() {},
  async deleteDatabaseAsync(path) {
    if (connections.has(path)) throw new Error('Database is open');
    files.delete(path);
  },
});
