const base = require('../../.eslintrc.json');

module.exports = {
  ...base,
  parser: require.resolve('@typescript-eslint/parser'),
  parserOptions: {
    project: './tsconfig.json',
    tsconfigRootDir: __dirname,
  },
  ignorePatterns: ['dist/', 'node_modules/', '.expo/'],
};
