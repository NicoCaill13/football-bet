/* ESLint 8 configuration (eslintrc format). */
module.exports = {
  root: true,
  parser: '@typescript-eslint/parser',
  parserOptions: { ecmaVersion: 2021, sourceType: 'module' },
  env: { node: true, es2021: true, jest: true },
  plugins: ['@typescript-eslint'],
  extends: [
    'eslint:recommended',
    'plugin:@typescript-eslint/recommended',
    'plugin:prettier/recommended',
  ],
  ignorePatterns: ['dist/', 'coverage/', 'node_modules/', '.eslintrc.cjs'],
  rules: {
    '@typescript-eslint/no-explicit-any': 'error',
    '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
  },
  overrides: [
    {
      // Pure domain: no framework, persistence, I/O, clock or randomness.
      files: ['src/domain/**/*.ts'],
      rules: {
        'no-restricted-imports': [
          'error',
          {
            patterns: [
              '@nestjs/*',
              '@prisma/*',
              'axios',
              'fs',
              'http',
              'https',
              'node:*',
              '**/application/**',
              '**/infrastructure/**',
              '**/interfaces/**',
            ],
          },
        ],
        'no-restricted-properties': [
          'error',
          { object: 'Date', property: 'now' },
          { object: 'Math', property: 'random' },
        ],
        'no-restricted-syntax': [
          'error',
          {
            selector: "NewExpression[callee.name='Date'][arguments.length=0]",
            message: 'Pass the decision instant explicitly.',
          },
        ],
        'no-restricted-globals': ['error', 'process', 'fetch', 'setTimeout', 'setInterval'],
      },
    },
    {
      files: ['src/application/**/*.ts'],
      rules: {
        'no-restricted-imports': [
          'error',
          { patterns: ['@nestjs/*', '@prisma/*', '**/infrastructure/**', '**/interfaces/**'] },
        ],
      },
    },
  ],
};
