const { Pool } = require('pg');
require('dotenv').config();

let db;

if (process.env.DATABASE_URL) {
  try {
    const poolConfig = {
      connectionString: process.env.DATABASE_URL,
      ssl: process.env.DATABASE_URL.includes('localhost') ? false : {
        rejectUnauthorized: false
      },
      max: 10,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 10000,
    };

    const pool = new Pool(poolConfig);

    pool.on('error', (err) => {
      console.error('[CORE DB ERROR] Unexpected error on idle client:', err.message);
    });

    pool.query('SELECT NOW()', (err) => {
      if (err) {
        console.warn('[CORE DB] Database is unreachable:', err.message);
      } else {
        console.log('[CORE DB] Connected successfully to Medo-Veda Primary Instance.');
      }
    });

    setInterval(() => {
      pool.query('SELECT 1').catch(() => {});
    }, 40000);

    db = pool;
  } catch (err) {
    console.warn('[AI Studio] DB not connected — mock active:', err.message);
    db = {
      query: async () => ({ rows: [] }),
      connect: async () => ({ query: async () => ({ rows: [] }), release: () => {} })
    };
  }
} else {
  console.warn('[AI Studio] DATABASE_URL not set — using in-memory mock DB');
  db = {
    query: async () => ({ rows: [] }),
    connect: async () => ({ query: async () => ({ rows: [] }), release: () => {} })
  };
}

const transparentQuery = async (text, params) => {
  try {
    return await db.query(text, params);
  } catch (err) {
    console.error(`[DB ERROR] ${err.message} | Query: ${text.substring(0, 50)}...`);
    throw err;
  }
};

module.exports = {
  query: transparentQuery,
  originalPool: db
};
