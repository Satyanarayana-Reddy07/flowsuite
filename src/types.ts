import type { PrismaClient } from '@prisma/client';

export type Database = PrismaClient;
export type Role = 'Owner' | 'Admin' | 'Manager' | 'Member';
export interface User {
  id: number;
  org_id: number;
  name: string;
  role: Role;
  tv: number;
}
export class AppError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code = 'ERROR',
  ) {
    super(message);
  }
}
export function fail(status: number, message: string, code = 'ERROR'): never {
  throw new AppError(status, message, code);
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      u: User; // set by the login middleware
    }
  }
}
