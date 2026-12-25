import { writeFileSync } from 'node:fs';
import { PrismaClient } from '.prisma/engine-client';
import { Instant, parseInstant } from '../../domain/shared/instant';

/** Entry point shared by every command: one clear line on stderr and exit code 1 on failure. */
export function runCli(main: () => Promise<void>): void {
  main().catch((error: unknown) => {
    process.stderr.write(
      `${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  });
}

/** Value of a counting option, or the default when it is absent. */
export function positiveInteger(
  option: string,
  value: string | undefined,
  defaultValue: number,
): number {
  if (value === undefined) return defaultValue;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1)
    throw new Error(`${option} expects a positive integer, got "${value}".`);
  return parsed;
}

/** Midnight UTC of a YYYY-MM-DD option, or null when it is absent. */
export function utcDate(
  option: string,
  value: string | undefined,
): Instant | null {
  if (value === undefined) return null;
  const parsed = parseInstant(`${value}T00:00:00Z`);
  if (!parsed.ok)
    throw new Error(`${option} expects a date YYYY-MM-DD, got "${value}".`);
  return parsed.value;
}

/** Runs with an engine database client, always disconnected afterwards. */
export async function withPrisma<T>(
  run: (prisma: PrismaClient) => Promise<T>,
): Promise<T> {
  const prisma = new PrismaClient();
  try {
    return await run(prisma);
  } finally {
    await prisma.$disconnect();
  }
}

/** Writes a JSON report and says where. Does nothing without a path. */
export function writeJsonReport(
  path: string | undefined,
  report: unknown,
  indent = 2,
): void {
  if (!path) return;
  writeFileSync(path, `${JSON.stringify(report, null, indent)}\n`);
  process.stdout.write(`JSON report written to ${path}\n`);
}
