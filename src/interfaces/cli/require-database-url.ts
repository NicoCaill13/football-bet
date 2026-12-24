/** Shared by every engine CLI: a clear message instead of a Prisma validation error. */
export function requireDatabaseUrl(): void {
  if (!process.env.ENGINE_DATABASE_URL) {
    throw new Error('ENGINE_DATABASE_URL is required.');
  }
}
