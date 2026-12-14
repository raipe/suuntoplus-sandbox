// @ts-check
import js from '@eslint/js';
import stylistic from '@stylistic/eslint-plugin';
import { defineConfig, globalIgnores } from 'eslint/config';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default defineConfig([
  globalIgnores(['dist/', 'vendor/', 'wasm/', '.toolchain/', 'test/apps/', 'calibration/']),
  {
    files: ['**/*.{ts,js,mjs}'],
    extends: [js.configs.recommended, tseslint.configs.recommendedTypeChecked],
    plugins: {
      '@stylistic': stylistic,
    },
    languageOptions: {
      globals: globals.node,
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      // A `let` read by closures before its single assignment can't be const.
      'prefer-const': ['error', { ignoreReadBeforeAssign: true }],
      '@stylistic/max-len': ['error', { code: 120, ignoreRegExpLiterals: true }],

      'array-callback-return': 'error',
      'default-case-last': 'error',
      'eqeqeq': ['error', 'smart'],
      'no-promise-executor-return': 'error',
      'no-self-compare': 'error',
      'no-template-curly-in-string': 'error',
      'no-unmodified-loop-condition': 'error',
      'no-unreachable-loop': 'error',

      // Engine values are stringified the way the watch's JavaScript engine does it.
      '@typescript-eslint/no-base-to-string': 'off',
      '@typescript-eslint/consistent-type-imports': 'error',
      '@typescript-eslint/no-floating-promises': ['error', {
        allowForKnownSafeCalls: [
          { from: 'package', package: 'node:test', name: ['test', 'it', 'describe', 'suite'] },
        ],
      }],
      '@typescript-eslint/return-await': ['error', 'in-try-catch'],
      '@typescript-eslint/switch-exhaustiveness-check': ['error', { considerDefaultExhaustiveForUnions: true }],
    },
  },
  {
    // Not in tsconfig: untyped JavaScript, where every parameter is `any`.
    files: ['**/*.{js,mjs}'],
    extends: [tseslint.configs.disableTypeChecked],
  },
  {
    // Fakes implement promise-returning interfaces without awaiting anything.
    files: ['test/**'],
    rules: {
      '@typescript-eslint/require-await': 'off',
    },
  },
]);
