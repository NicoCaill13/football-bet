import { execFileSync } from 'node:child_process';
import { requireTestDatabaseUrl } from './engine-test-db';

/** Applies the versioned engine migrations to the test database (idempotent). */
export default function globalSetup(): void {
  const url = requireTestDatabaseUrl();
  execFileSync(
    'npx',
    ['prisma', 'migrate', 'deploy', '--schema', 'prisma/engine/schema.prisma'],
    { env: { ...process.env, ENGINE_DATABASE_URL: url }, stdio: 'inherit' },
  );
}
