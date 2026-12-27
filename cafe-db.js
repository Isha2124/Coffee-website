const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const initSqlJs = require('sql.js');

const DB_PATH = process.env.CAFE_DB_PATH
  ? path.resolve(process.env.CAFE_DB_PATH)
  : path.join(__dirname, 'data', 'id_cafe.db');

let db = null;
let SQL = null;

function sha1(value) {
  return crypto.createHash('sha1').update(String(value || '')).digest('hex');
}

function slugify(value) {
  return (
    String(value || '')
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || `item-${Date.now()}`
  );
}

function ensureDir(filePath) {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

function persist() {
  if (!db) return;
  ensureDir(DB_PATH);
  const data = db.export();
  fs.writeFileSync(DB_PATH, Buffer.from(data));
}

function all(sql, params = []) {
  const stmt = db.prepare(sql);
  stmt.bind(params);
  const rows = [];
  while (stmt.step()) {
    rows.push(stmt.getAsObject());
  }
  stmt.free();
  return rows;
}

function get(sql, params = []) {
  const rows = all(sql, params);
  return rows.length ? rows[0] : null;
}

function run(sql, params = [], options = { persist: true }) {
  db.run(sql, params);
  const changesRes = db.exec('SELECT changes() AS changes, last_insert_rowid() AS lastInsertRowid');
  const row = changesRes[0]?.values?.[0] || [0, 0];
  const shouldPersist = options === false ? false : options?.persist !== false;
  if (shouldPersist) {
    persist();
  }
  return {
    changes: Number(row[0]) || 0,
    lastInsertRowid: Number(row[1]) || 0
  };
}

async function initDb() {
  if (db) return db;
  SQL = await initSqlJs();
  ensureDir(DB_PATH);

  if (fs.existsSync(DB_PATH)) {
    const buffer = fs.readFileSync(DB_PATH);
    db = new SQL.Database(buffer);
  } else {
    db = new SQL.Database();
  }

  db.run('PRAGMA foreign_keys = ON;');
  return db;
}

module.exports = {
  initDb,
  all,
  get,
  run,
  persist,
  sha1,
  slugify,
  DB_PATH
};
