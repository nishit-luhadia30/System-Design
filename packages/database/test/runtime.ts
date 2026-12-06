import { createInMemoryDatabase } from './mock-prisma.js';

const database = createInMemoryDatabase();

export const prisma = database.prisma;
export const OutboxStatus = database.OutboxStatus;
export const Prisma = database.Prisma;
