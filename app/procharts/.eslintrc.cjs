// Kept as its own root config rather than extending ../../.eslintrc.json: the root config is
// type-aware across every package, and pointing it at the ~440 files here made a full lint run
// prohibitively slow. The rules code.md 3.1 mandates are mirrored below instead, so the app is
// held to the same standard the root enforces.
//
// no-non-null-assertion is `warn`, not `error`, on purpose: there are ~240 existing `!` uses,
// 134 of them in chart-workspace.tsx. Landing it as an error would make the app unlintable in
// one step. It is a warning so new ones are visible while the backlog is worked down -- see
// todo.md.
module.exports = {
  root: true,
  parser: '@typescript-eslint/parser',
  parserOptions: {
    ecmaVersion: 2022,
    sourceType: 'module',
    project: ['./tsconfig.json'],
    tsconfigRootDir: __dirname,
  },
  plugins: ['@typescript-eslint', 'import'],
  extends: ['eslint:recommended', 'plugin:@typescript-eslint/recommended'],
  rules: {
    '@typescript-eslint/consistent-type-imports': 'error',
    '@typescript-eslint/no-explicit-any': 'error',
    '@typescript-eslint/no-non-null-assertion': 'warn',
    '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
    eqeqeq: ['error', 'always', { null: 'ignore' }],
    'import/order': [
      'error',
      {
        groups: ['builtin', 'external', 'internal', 'parent', 'sibling', 'index'],
        'newlines-between': 'ignore',
        pathGroups: [{ pattern: '@/**', group: 'internal', position: 'before' }],
        pathGroupsExcludedImportTypes: ['builtin'],
      },
    ],
    'no-console': ['warn', { allow: ['warn', 'error'] }],
  },
  ignorePatterns: ['.next', 'node_modules', 'next-env.d.ts'],
};
