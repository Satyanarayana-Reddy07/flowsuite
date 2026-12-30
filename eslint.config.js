const js = require('@eslint/js');
module.exports = [
  { ignores: ['dist/**'] },
  js.configs.recommended,
  {
    languageOptions: {
      sourceType: 'commonjs',
      globals: { require: 'readonly', module: 'writable', process: 'readonly', console: 'readonly', fetch: 'readonly' },
    },
    // Express error handlers need all four arguments, even if "next" is unused
    rules: { 'no-unused-vars': ['error', { argsIgnorePattern: '^next$' }] },
  },
];
