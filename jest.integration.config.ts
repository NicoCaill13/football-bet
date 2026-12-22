import type { Config } from 'jest';

// Engine persistence integration tests. Requires ENGINE_TEST_DATABASE_URL (a *_test database)
// and a generated engine client (npm run engine:prisma:generate). Not part of `npm test`.
const config: Config = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  roots: ['<rootDir>/test/integration'],
  moduleFileExtensions: ['ts', 'js', 'json'],
  testMatch: ['**/*.int-spec.ts'],
  setupFilesAfterEnv: ['<rootDir>/test/jest.setup.ts'],
  globalSetup: '<rootDir>/test/integration/global-setup.ts',
  maxWorkers: 1,
};
export default config;
