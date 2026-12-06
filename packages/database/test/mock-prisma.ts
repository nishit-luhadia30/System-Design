import { randomUUID } from 'node:crypto';

type Row = Record<string, any>;
type Delegate = Record<string, (...args: any[]) => Promise<any>>;

const modelNames = [
  'apiKey',
  'deadLetterEvent',
  'idempotencyRecord',
  'inAppNotification',
  'notification',
  'notificationDelivery',
  'notificationPreference',
  'notificationTemplate',
  'notificationTemplateVersion',
  'outboxEvent',
  'retryRecord',
  'scheduledNotification',
  'tenant',
  'tenantRateLimit',
  'user',
] as const;

function clone<T>(value: T): T {
  if (value instanceof Date) {
    return new Date(value.getTime()) as T;
  }
  if (Array.isArray(value)) {
    return value.map(clone) as T;
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, clone(item)])
    ) as T;
  }
  return value;
}

function createDefaults(model: string, data: Row): Row {
  const now = new Date();
  const defaults: Row = {
    id: `${model}_${randomUUID()}`,
    createdAt: now,
    updatedAt: now,
  };

  if (model === 'apiKey') {
    Object.assign(defaults, { revokedAt: null, expiresAt: null });
  } else if (model === 'notification') {
    Object.assign(defaults, {
      status: 'PENDING',
      priority: 'NORMAL',
      category: null,
      channels: [],
      payload: {},
      templateId: null,
      templateVersionId: null,
      scheduledAt: null,
      correlationId: null,
    });
  } else if (model === 'notificationDelivery') {
    Object.assign(defaults, {
      status: 'PENDING',
      attemptCount: 0,
      providerMessageId: null,
      error: null,
      lastErrorCode: null,
      lastAttemptAt: null,
      nextAttemptAt: null,
      deliveredAt: null,
    });
  } else if (model === 'inAppNotification') {
    Object.assign(defaults, { readAt: null, data: null, deliveryId: null });
  } else if (model === 'outboxEvent') {
    Object.assign(defaults, {
      status: 'PENDING',
      attempts: 0,
      publishedAt: null,
      lastError: null,
      availableAt: now,
    });
  } else if (model === 'tenantRateLimit') {
    Object.assign(defaults, {
      requestsPerSecond: 10,
      burstCapacity: 20,
      notificationsPerMinute: 100,
      notificationsPerDay: 10000,
      enabled: true,
    });
  } else if (model === 'idempotencyRecord') {
    Object.assign(defaults, { responsePayload: null });
  } else if (model === 'notificationPreference') {
    Object.assign(defaults, { enabled: true });
  } else if (model === 'scheduledNotification') {
    Object.assign(defaults, {
      status: 'SCHEDULED',
      dispatchedAt: null,
      cancelledAt: null,
    });
  }

  return { ...defaults, ...data };
}

function matchesValue(value: any, condition: any): boolean {
  if (condition instanceof Date) {
    return value instanceof Date && value.getTime() === condition.getTime();
  }
  if (condition === null || typeof condition !== 'object' || Array.isArray(condition)) {
    return value === condition;
  }
  if ('has' in condition) {
    return Array.isArray(value) && value.includes(condition.has);
  }
  if ('hasSome' in condition) {
    return Array.isArray(value) && condition.hasSome.some((item: any) => value.includes(item));
  }
  if ('in' in condition && !condition.in.includes(value)) {
    return false;
  }
  if ('notIn' in condition && condition.notIn.includes(value)) {
    return false;
  }
  if ('equals' in condition && !matchesValue(value, condition.equals)) {
    return false;
  }
  if ('not' in condition && matchesValue(value, condition.not)) {
    return false;
  }
  if ('gt' in condition && !(value > condition.gt)) {
    return false;
  }
  if ('gte' in condition && !(value >= condition.gte)) {
    return false;
  }
  if ('lt' in condition && !(value < condition.lt)) {
    return false;
  }
  if ('lte' in condition && !(value <= condition.lte)) {
    return false;
  }
  if ('contains' in condition && !String(value).includes(condition.contains)) {
    return false;
  }
  return true;
}

export function createInMemoryDatabase() {
  const tables = new Map<string, Row[]>(modelNames.map((name) => [name, []]));
  const lockedOutboxIds = new Set<string>();

  const relationRows = (model: string, row: Row, relation: string): Row[] => {
    if (model === 'notificationDelivery' && relation === 'notification') {
      const related = tables.get('notification')!.find((item) => item.id === row.notificationId);
      return related ? [related] : [];
    }
    if (model === 'notification' && relation === 'deliveries') {
      return tables.get('notificationDelivery')!.filter((item) => item.notificationId === row.id);
    }
    if (model === 'notification' && relation === 'scheduledNotification') {
      const related = tables.get('scheduledNotification')!.find((item) => item.notificationId === row.id);
      return related ? [related] : [];
    }
    return [];
  };

  const matches = (model: string, row: Row, where: Row = {}): boolean =>
    Object.entries(where).every(([key, condition]) => {
      if (key === 'OR') {
        return condition.some((part: Row) => matches(model, row, part));
      }
      if (key === 'AND') {
        return condition.every((part: Row) => matches(model, row, part));
      }
      if (key === 'NOT') {
        return !matches(model, row, condition);
      }
      if (key === 'notification' && model === 'notificationDelivery') {
        return relationRows(model, row, key).some((related) =>
          matches('notification', related, condition)
        );
      }
      if (key === 'deliveries' && model === 'notification') {
        const related = relationRows(model, row, key);
        if ('some' in condition) {
          return related.some((item) => matches('notificationDelivery', item, condition.some));
        }
        if ('none' in condition) {
          return !related.some((item) => matches('notificationDelivery', item, condition.none));
        }
      }
      if (key in row) {
        return matchesValue(row[key], condition);
      }
      if (condition && typeof condition === 'object') {
        return matches(model, row, condition);
      }
      return false;
    });

  const project = (model: string, row: Row, args: Row = {}): Row => {
    let result: Row;
    if (args.select) {
      result = Object.fromEntries(
        Object.entries(args.select)
          .filter(([, selected]) => selected === true)
          .map(([key]) => [key, row[key]])
      );
    } else {
      result = { ...row };
    }

    for (const [relation, selection] of Object.entries(args.include || {})) {
      const related = relationRows(model, row, relation);
      if (relation === 'deliveries') {
        const options = selection === true ? {} : (selection as Row);
        let rows = related.filter((item) =>
          matches('notificationDelivery', item, options.where)
        );
        rows = orderRows(rows, options.orderBy);
        if (options.skip) rows = rows.slice(options.skip);
        if (options.take !== undefined) rows = rows.slice(0, options.take);
        result[relation] = rows.map((item) =>
          project('notificationDelivery', item, options)
        );
      } else {
        const options = selection === true ? {} : (selection as Row);
        result[relation] = related.length
          ? project(
              relation === 'notification' ? 'notification' : 'scheduledNotification',
              related[0],
              options
            )
          : null;
      }
    }
    return result;
  };

  const orderRows = (rows: Row[], orderBy?: Row | Row[]): Row[] => {
    if (!orderBy) return rows;
    const orders = Array.isArray(orderBy) ? orderBy : [orderBy];
    return [...rows].sort((a, b) => {
      for (const order of orders) {
        const [field, direction] = Object.entries(order)[0] || [];
        if (!field) continue;
        const left = a[field] instanceof Date ? a[field].getTime() : a[field];
        const right = b[field] instanceof Date ? b[field].getTime() : b[field];
        if (left < right) return direction === 'desc' ? 1 : -1;
        if (left > right) return direction === 'desc' ? -1 : 1;
      }
      return 0;
    });
  };

  const applyData = (row: Row, data: Row): Row => {
    for (const [field, value] of Object.entries(data)) {
      if (value && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Date)) {
        if ('increment' in value) row[field] = (row[field] ?? 0) + value.increment;
        else if ('decrement' in value) row[field] = (row[field] ?? 0) - value.decrement;
        else if ('set' in value) row[field] = value.set;
        else row[field] = value;
      } else {
        row[field] = value;
      }
    }
    row.updatedAt = new Date();
    return row;
  };

  const createClient = (transactionLocks = new Set<string>()) => {
    const client: Record<string, any> = {};

    for (const model of modelNames) {
      const rows = tables.get(model)!;
      const delegate: Delegate = {
        findUnique: async ({ where, ...args }: Row) => {
          const row = rows.find((item) => matches(model, item, where));
          return row ? project(model, row, args) : null;
        },
        findFirst: async ({ where, ...args }: Row = {}) => {
          const row = orderRows(rows.filter((item) => matches(model, item, where)), args.orderBy)[0];
          return row ? project(model, row, args) : null;
        },
        findMany: async ({ where, ...args }: Row = {}) => {
          let found = orderRows(rows.filter((item) => matches(model, item, where)), args.orderBy);
          if (args.skip) found = found.slice(args.skip);
          if (args.take !== undefined) found = found.slice(0, args.take);
          return found.map((item) => project(model, item, args));
        },
        count: async ({ where }: Row = {}) =>
          rows.filter((item) => matches(model, item, where)).length,
        create: async ({ data }: Row) => {
          const row = createDefaults(model, clone(data));
          rows.push(row);
          return { ...row };
        },
        createMany: async ({ data }: Row) => {
          const items = Array.isArray(data) ? data : [data];
          rows.push(...items.map((item: Row) => createDefaults(model, clone(item))));
          return { count: items.length };
        },
        createManyAndReturn: async ({ data }: Row) => {
          const items = Array.isArray(data) ? data : [data];
          const created = items.map((item: Row) => createDefaults(model, clone(item)));
          rows.push(...created);
          return created.map((item: Row) => ({ ...item }));
        },
        update: async ({ where, data, ...args }: Row) => {
          const row = rows.find((item) => matches(model, item, where));
          if (!row) throw new Error(`Record not found in ${model}`);
          return project(model, applyData(row, clone(data)), args);
        },
        updateMany: async ({ where, data }: Row) => {
          const found = rows.filter((item) => matches(model, item, where));
          found.forEach((item) => applyData(item, clone(data)));
          return { count: found.length };
        },
        upsert: async ({ where, create, update, ...args }: Row) => {
          const row = rows.find((item) => matches(model, item, where));
          if (row) return project(model, applyData(row, clone(update)), args);
          const created = createDefaults(model, clone(create));
          rows.push(created);
          return project(model, created, args);
        },
        deleteMany: async ({ where }: Row = {}) => {
          const remaining = rows.filter((item) => !matches(model, item, where));
          const count = rows.length - remaining.length;
          rows.splice(0, rows.length, ...remaining);
          return { count };
        },
      };
      client[model] = delegate;
    }

    client.$queryRaw = async (strings: TemplateStringsArray, ...values: any[]) => {
      const sql = strings.join('?');
      if (!sql.includes('outbox_events')) return [{ '1': 1 }];

      const requestedId = /WHERE\s+id\s*=\s*\?/i.test(sql) ? values[0] : undefined;
      let eligible = tables
        .get('outboxEvent')!
        .filter(
          (row) =>
            row.status === 'PENDING' &&
            row.availableAt <= new Date() &&
            !lockedOutboxIds.has(row.id)
        );
      if (requestedId) {
        eligible = eligible.filter((row) => row.id === requestedId);
      } else {
        eligible = orderRows(eligible, { createdAt: 'asc' }).slice(0, Number(values[0]) || 20);
      }

      for (const row of eligible) {
        lockedOutboxIds.add(row.id);
        transactionLocks.add(row.id);
      }
      return eligible.map(({ id }) => ({ id }));
    };

    client.$transaction = async (callback: (tx: Record<string, any>) => Promise<any>) => {
      const snapshot = new Map(
        [...tables].map(([model, rows]) => [model, clone(rows)])
      );
      const transactionLocks = new Set<string>();
      try {
        return await callback(createClient(transactionLocks));
      } catch (error) {
        for (const [model, rows] of snapshot) {
          const currentRows = tables.get(model)!;
          currentRows.splice(0, currentRows.length, ...rows);
        }
        throw error;
      } finally {
        for (const id of transactionLocks) {
          lockedOutboxIds.delete(id);
        }
      }
    };
    client.$connect = async () => {};
    client.$disconnect = async () => {};

    return client;
  };

  class PrismaClientKnownRequestError extends Error {
    code: string;
    constructor(message: string, options: { code: string }) {
      super(message);
      this.code = options.code;
    }
  }

  const prisma = createClient();
  return {
    prisma,
    OutboxStatus: {
      PENDING: 'PENDING',
      PUBLISHED: 'PUBLISHED',
      FAILED: 'FAILED',
    },
    Prisma: { PrismaClientKnownRequestError },
  };
}
