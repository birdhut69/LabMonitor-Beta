module.exports = {
  ignores: ['node_modules/**', 'coverage/**', 'screenshots/**', 'logs/**', 'public/**', '.env', '.DS_Store'],
  languageOptions: {
    ecmaVersion: 2021,
    sourceType: 'script',
    globals: {
      require: 'readonly',
      module: 'writable',
      exports: 'writable',
      process: 'readonly',
      __dirname: 'readonly',
      __filename: 'readonly',
      Buffer: 'readonly',
      URL: 'readonly',
      fetch: 'readonly',
      global: 'readonly',
      console: 'readonly',
      setTimeout: 'readonly',
      clearTimeout: 'readonly',
      setInterval: 'readonly',
      clearInterval: 'readonly',
      setImmediate: 'readonly',
      clearImmediate: 'readonly',
      describe: 'readonly',
      it: 'readonly',
      test: 'readonly',
      beforeAll: 'readonly',
      afterAll: 'readonly',
      beforeEach: 'readonly',
      afterEach: 'readonly',
      expect: 'readonly',
      jest: 'readonly'
    }
  },
  rules: {
    'no-console': 'off',
    'no-unused-vars': ['warn', { argsIgnorePattern: '^_' }],
    'no-undef': 'error'
  }
};
