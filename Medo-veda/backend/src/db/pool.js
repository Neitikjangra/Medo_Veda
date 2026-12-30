const { Pool } = require('pg');
const crypto = require('crypto');
require('dotenv').config();

/**
 * In-memory PostgreSQL-compatible fallback store used when DATABASE_URL is not set.
 * Supports the exact queries issued by authController, personaController,
 * scanController, and dashboardController so every feature works end-to-end.
 */
function createInMemoryDb() {
  const users = new Map(); // id -> user
  const usersByEmail = new Map(); // lower email -> id
  const personas = new Map(); // user_id -> persona
  const scans = new Map(); // id -> scan

  const query = async (text, params = []) => {
    const sql = String(text || '').replace(/\s+/g, ' ').trim();
    const upper = sql.toUpperCase();

    // Health / keep-alive
    if (upper === 'SELECT NOW()' || upper === 'SELECT 1') {
      return { rows: [{ now: new Date().toISOString() }] };
    }

    // USERS: INSERT
    if (upper.startsWith('INSERT INTO USERS')) {
      const [emailRaw, password_hash, name] = params;
      const email = String(emailRaw || '').trim().toLowerCase();
      if (!email || !password_hash) {
        throw new Error('Invalid user data');
      }
      if (usersByEmail.has(email)) {
        const err = new Error('duplicate key value violates unique constraint "users_email_key"');
        err.code = '23505';
        throw err;
      }
      const id = crypto.randomUUID();
      const now = new Date().toISOString();
      const user = { id, email: String(emailRaw).trim(), password_hash, name: name || 'User', created_at: now, updated_at: now };
      users.set(id, user);
      usersByEmail.set(email, id);
      return { rows: [{ id: user.id, email: user.email, name: user.name }] };
    }

    // USERS: SELECT by email
    if (upper.startsWith('SELECT * FROM USERS WHERE EMAIL')) {
      const email = String(params[0] || '').trim().toLowerCase();
      const id = usersByEmail.get(email);
      const user = id ? users.get(id) : null;
      return { rows: user ? [user] : [] };
    }

    // PERSONAS: UPSERT
    if (upper.startsWith('INSERT INTO PERSONAS')) {
      const [user_id, age, gender, health_conditions, health_goals, dietary_preferences, weight, height] = params;
      const existing = personas.get(user_id);
      const now = new Date().toISOString();
      const persona = {
        id: existing?.id || crypto.randomUUID(),
        user_id,
        age: age ?? null,
        gender: gender ?? null,
        health_conditions: Array.isArray(health_conditions) ? health_conditions : [],
        health_goals: Array.isArray(health_goals) ? health_goals : [],
        dietary_preferences: Array.isArray(dietary_preferences) ? dietary_preferences : [],
        weight: weight ?? null,
        height: height ?? null,
        created_at: existing?.created_at || now,
        updated_at: now,
      };
      personas.set(user_id, persona);
      return { rows: [persona] };
    }

    // PERSONAS: SELECT by user_id
    if (upper.startsWith('SELECT * FROM PERSONAS WHERE USER_ID')) {
      const persona = personas.get(params[0]);
      return { rows: persona ? [persona] : [] };
    }

    // SCANS: INSERT
    if (upper.startsWith('INSERT INTO SCANS')) {
      const [user_id, input_method, analysis_result, overall_verdict, product_name, health_score, input_image] = params;
      const id = crypto.randomUUID();
      const parsedAnalysis = typeof analysis_result === 'string'
        ? (() => { try { return JSON.parse(analysis_result); } catch { return {}; } })()
        : (analysis_result || {});
      const scan = {
        id,
        user_id: user_id || null,
        input_method: input_method || 'text',
        analysis_result: parsedAnalysis,
        overall_verdict: overall_verdict || 'limit',
        product_name: product_name || 'Clinical Analysis',
        health_score: Number.isFinite(Number(health_score)) ? Number(health_score) : 50,
        input_image: input_image || null,
        created_at: new Date().toISOString(),
      };
      scans.set(id, scan);
      return { rows: [{ id: scan.id }] };
    }

    // SCANS: SELECT by user_id
    if (upper.includes('FROM SCANS WHERE USER_ID')) {
      const userId = params[0];
      const limitMatch = upper.match(/LIMIT\s+(\d+)/);
      const limit = limitMatch ? parseInt(limitMatch[1], 10) : Infinity;
      const rows = Array.from(scans.values())
        .filter((s) => s.user_id === userId)
        .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
        .slice(0, limit);
      return { rows };
    }

    // SCANS: SELECT by id
    if (upper.startsWith('SELECT * FROM SCANS WHERE ID')) {
      const scan = scans.get(params[0]);
      return { rows: scan ? [scan] : [] };
    }

    return { rows: [] };
  };

  return {
    query,
    connect: async () => ({ query, release: () => {} }),
  };
}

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
    console.warn('[AI Studio] DB not connected — in-memory store active:', err.message);
    db = createInMemoryDb();
  }
} else {
  console.warn('[AI Studio] DATABASE_URL not set — using in-memory store fallback');
  db = createInMemoryDb();
}

const transparentQuery = async (text, params) => {
  try {
    return await db.query(text, params);
  } catch (err) {
    console.error(`[DB ERROR] ${err.message} | Query: ${String(text || '').substring(0, 50)}...`);
    throw err;
  }
};

module.exports = {
  query: transparentQuery,
  originalPool: db
};
