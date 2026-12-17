import ts from 'typescript-eslint'
export default [
  { ignores: ['**/.next/**', '**/dist/**', 'coverage/**'] },
  {
    files: ['**/*.ts', '**/*.tsx'],
    languageOptions: { parser: ts.parser },
    rules: { 'no-debugger': 'error', 'no-constant-condition': 'error' },
  },
]
