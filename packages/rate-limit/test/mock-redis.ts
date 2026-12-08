import type { Redis } from 'ioredis';

interface TokenBucketEntry {
  tokens: number;
  lastRefillMs: number;
  expiresAtMs?: number;
}

interface CounterEntry {
  value: number;
  expiresAtMs?: number;
}

/**
 * In-memory Redis mock supporting the Lua eval scripts and key operations
 * used by TokenBucketLimiter and NotificationQuotaLimiter unit tests.
 */
export function createMockRedis(): Redis {
  const hashes = new Map<string, TokenBucketEntry>();
  const counters = new Map<string, CounterEntry>();

  const pruneIfExpired = (key: string, nowMs: number) => {
    const h = hashes.get(key);
    if (h?.expiresAtMs !== undefined && nowMs >= h.expiresAtMs) {
      hashes.delete(key);
    }
    const c = counters.get(key);
    if (c?.expiresAtMs !== undefined && nowMs >= c.expiresAtMs) {
      counters.delete(key);
    }
  };

  const mock = {
    async eval(script: string, numKeys: number, ...args: Array<string | number>) {
      const now = Date.now();

      if (numKeys === 1 && script.includes('lastRefillMs')) {
        const key = String(args[0]);
        const capacity = Number(args[1]);
        const refillRate = Number(args[2]);
        const nowMs = Number(args[3]);
        const requested = Number(args[4]);
        const ttlSec = Number(args[5]);

        pruneIfExpired(key, nowMs);
        const existing = hashes.get(key);

        let tokens: number;
        let lastRefillMs: number;

        if (!existing) {
          tokens = capacity;
          lastRefillMs = nowMs;
        } else {
          const elapsedMs = Math.max(0, nowMs - existing.lastRefillMs);
          const tokensToAdd = (elapsedMs * refillRate) / 1000.0;
          tokens = Math.min(capacity, existing.tokens + tokensToAdd);
          lastRefillMs = nowMs;
        }

        let allowed = 0;
        let retryAfterMs = 0;

        if (tokens >= requested) {
          tokens -= requested;
          allowed = 1;
        } else {
          const missing = requested - tokens;
          retryAfterMs = refillRate > 0 ? Math.ceil((missing * 1000.0) / refillRate) : 1000;
        }

        hashes.set(key, {
          tokens,
          lastRefillMs,
          expiresAtMs: nowMs + ttlSec * 1000,
        });

        return [allowed, Math.floor(tokens), retryAfterMs];
      }

      if (numKeys === 2 && script.includes('MINUTE_QUOTA_EXCEEDED')) {
        const minKey = String(args[0]);
        const dayKey = String(args[1]);
        const maxPerMin = Number(args[2]);
        const maxPerDay = Number(args[3]);
        const requested = Number(args[4]);
        const minTtlSec = Number(args[5]);
        const dayTtlSec = Number(args[6]);
        const remainingMinMs = Number(args[7]);
        const remainingDayMs = Number(args[8]);

        pruneIfExpired(minKey, now);
        pruneIfExpired(dayKey, now);

        const currMin = counters.get(minKey)?.value ?? 0;
        const currDay = counters.get(dayKey)?.value ?? 0;

        if (currMin + requested > maxPerMin) {
          return [0, 'MINUTE_QUOTA_EXCEEDED', remainingMinMs, Math.max(0, maxPerMin - currMin)];
        }

        if (currDay + requested > maxPerDay) {
          return [0, 'DAY_QUOTA_EXCEEDED', remainingDayMs, Math.max(0, maxPerDay - currDay)];
        }

        const newMin = currMin + requested;
        counters.set(minKey, {
          value: newMin,
          expiresAtMs:
            newMin === requested ? now + minTtlSec * 1000 : counters.get(minKey)?.expiresAtMs,
        });

        const newDay = currDay + requested;
        counters.set(dayKey, {
          value: newDay,
          expiresAtMs:
            newDay === requested ? now + dayTtlSec * 1000 : counters.get(dayKey)?.expiresAtMs,
        });

        return [1, 'OK', 0, Math.max(0, maxPerMin - newMin)];
      }

      throw new Error(`Unsupported Lua script in mock Redis (numKeys=${numKeys})`);
    },

    async keys(pattern: string): Promise<string[]> {
      const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
      const regex = new RegExp(`^${escaped}$`);
      const allKeys = new Set([...hashes.keys(), ...counters.keys()]);
      return Array.from(allKeys).filter((k) => regex.test(k));
    },

    async del(...keys: string[]): Promise<number> {
      let deleted = 0;
      for (const k of keys) {
        if (hashes.delete(k)) deleted++;
        if (counters.delete(k)) deleted++;
      }
      return deleted;
    },

    disconnect(): void {
      hashes.clear();
      counters.clear();
    },
  };

  return mock as unknown as Redis;
}
