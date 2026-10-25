import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import tseslint from 'typescript-eslint'
import { defineConfig, globalIgnores } from 'eslint/config'

export default defineConfig([
  globalIgnores(['dist', 'src-tauri/target']),
  {
    files: ['**/*.{ts,tsx}'],
    extends: [
      js.configs.recommended,
      tseslint.configs.recommended,
      reactHooks.configs.flat.recommended,
      reactRefresh.configs.vite,
    ],
    languageOptions: {
      globals: globals.browser,
    },
  },
  {
    files: ['src/components/session/mavlink/common/**/*.{ts,tsx}', 'src/services/mavlink/common/**/*.ts'],
    rules: {
      'no-restricted-imports': ['error', { patterns: [{
        group: ['**/px4/**', '**/hammer/**', '**/px4ParameterMetadata*'],
        message: 'Shared MAVLink code must receive device-specific behavior through the composition layer.',
      }] }],
    },
  },
  {
    files: ['src/components/session/mavlink/px4/**/*.{ts,tsx}', 'src/services/mavlink/px4/**/*.ts'],
    rules: {
      'no-restricted-imports': ['error', { patterns: [{ group: ['**/hammer/**'], message: 'PX4 modules must not depend on Hammer modules.' }] }],
    },
  },
  {
    files: ['src/components/session/mavlink/hammer/**/*.{ts,tsx}', 'src/services/mavlink/hammer/**/*.ts'],
    rules: {
      'no-restricted-imports': ['error', { patterns: [{ group: ['**/px4/**', '**/px4ParameterMetadata*'], message: 'Hammer modules must not depend on PX4 modules.' }] }],
    },
  },
])
