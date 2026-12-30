import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';
import react from 'eslint-plugin-react';
import reactHooks from 'eslint-plugin-react-hooks';
import security from 'eslint-plugin-security';
import prettier from 'eslint-config-prettier';

export default tseslint.config(
  { ignores: ['dist/', 'node_modules/', 'data/', 'playwright-report/', 'test-results/'] },
  js.configs.recommended,

  // Backend, scripts, tests (Node.js, plain JS)
  {
    files: ['src/**/*.js', 'scripts/**/*.js', 'test/**/*.js', '*.js'],
    languageOptions: { globals: globals.node },
    plugins: { security },
    rules: {
      ...security.configs.recommended.rules,
      // Too noisy: flags every `obj[key]` lookup, which is pervasive and almost always safe here.
      'security/detect-object-injection': 'off',
      'no-unused-vars': ['warn', { argsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' }],
      eqeqeq: ['error', 'always', { null: 'ignore' }],
      'no-var': 'error',
      'prefer-const': 'error',
    },
  },

  // Developer CLI tooling and tests: file paths come from local flags or temp dirs, not untrusted input.
  {
    files: ['scripts/**/*.js', 'test/**/*.js', 'playwright.config.js'],
    rules: { 'security/detect-non-literal-fs-filename': 'off' },
  },

  // React + TypeScript frontend
  {
    files: ['web/src/**/*.{ts,tsx}', 'vite.config.ts'],
    extends: [...tseslint.configs.recommended],
    languageOptions: { globals: globals.browser },
    plugins: { react, 'react-hooks': reactHooks },
    settings: { react: { version: '19.3' } },
    rules: {
      ...react.configs.recommended.rules,
      ...react.configs['jsx-runtime'].rules,
      ...reactHooks.configs.recommended.rules,
      eqeqeq: ['error', 'always', { null: 'ignore' }],
    },
  },

  prettier
);
