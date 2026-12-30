const { Redis } = require('@upstash/redis');
require('dotenv').config();

// MOCKED in-memory store used when Upstash Redis credentials are not configured
const memoryStore = new Map();

const hasUpstashConfig = Boolean(
  process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN
);

let redis = null;
if (hasUpstashConfig) {
  try {
    redis = new Redis({
      url: process.env.UPSTASH_REDIS_REST_URL,
      token: process.env.UPSTASH_REDIS_REST_TOKEN,
    });
  } catch (err) {
    console.warn('[Cache] Upstash init failed — falling back to in-memory Map:', err.message);
    redis = null;
  }
} else {
  console.warn('[Cache] UPSTASH_REDIS env vars not set — using in-memory Map fallback');
}

async function getCache(key) {
  if (!redis) {
    const entry = memoryStore.get(key);
    if (!entry) return null;
    if (entry.expiresAt && Date.now() > entry.expiresAt) {
      memoryStore.delete(key);
      return null;
    }
    return entry.value;
  }

  try {
    const data = await redis.get(key);
    if (data) {
      console.log(`[Cache HIT] Key: ${key}`);
      return data;
    }
    console.log(`[Cache MISS] Key: ${key}`);
    return null;
  } catch (err) {
    console.warn('[Cache] Redis Error:', err.message);
    return null;
  }
}

async function setCache(key, value, expireInSeconds = 3600) {
  if (!redis) {
    memoryStore.set(key, {
      value,
      expiresAt: expireInSeconds ? Date.now() + expireInSeconds * 1000 : null,
    });
    return;
  }

  try {
    await redis.set(key, value, { ex: expireInSeconds });
    console.log(`[Cache SET] Key: ${key}, Expire: ${expireInSeconds}s`);
  } catch (err) {
    console.warn('[Cache] Redis Error:', err.message);
  }
}

module.exports = { getCache, setCache };
