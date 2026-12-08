// @ts-check
import js from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default defineConfig([
  globalIgnores(['dist/', 'vendor/', 'wasm/', '.toolchain/', 'test/apps/']),
  {
    files: ['**/*.{ts,js,mjs}'],
    extends: [js.configs.recommended, tseslint.configs.recommended],
    languageOptions: {
      globals: globals.node,
    },
    rules: {
      // A `let` read by closures before its single assignment can't be const.
      'prefer-const': ['error', { ignoreReadBeforeAssign: true }],
    },
  },
]);
