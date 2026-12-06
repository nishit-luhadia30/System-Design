import { DEFAULT_TENANT_RATE_LIMITS } from '../src/types.js';

export { DEFAULT_TENANT_RATE_LIMITS };

export const tokenBucketLimiter = {
  async consume(_tenantId: string, settings = DEFAULT_TENANT_RATE_LIMITS) {
    return {
      allowed: true,
      remaining: settings.burstCapacity,
      retryAfterMs: 0,
      limit: settings.burstCapacity,
    };
  },
  async reset() {},
};

export const notificationQuotaLimiter = {
  async consume() {
    return {
      allowed: true,
      remaining: Number.MAX_SAFE_INTEGER,
      retryAfterMs: 0,
      limit: Number.MAX_SAFE_INTEGER,
      quotaType: 'none' as const,
    };
  },
  async reset() {},
};
