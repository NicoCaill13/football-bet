/* ESLint 8 legacy config. Engine code is strict; frozen legacy code is reported as warnings. */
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
      // Frozen legacy code: reported, not blocking, never modified outside an explicit ticket.
      files: [
        'src/{common,competitions,elo,fixtures,health,import,injuries,matches,odds,player-impact,prediction,prisma,teams,xg}/**/*.ts',
        'src/*.ts',
        'test/**/*.ts',
        'jest.config.ts',
      ],
      rules: {
        '@typescript-eslint/no-explicit-any': 'warn',
        '@typescript-eslint/no-unused-vars': 'warn',
        '@typescript-eslint/ban-ts-comment': 'warn',
        'prettier/prettier': 'warn',
        'prefer-const': 'warn',
        'no-constant-condition': 'warn',
        'no-self-assign': 'warn',
      },
    },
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
