import antfu from '@antfu/eslint-config'
import jsdoc from 'eslint-plugin-jsdoc'

export default antfu(
  {
    typescript: false,
    vue: true,
    jsx: false,
    jsdoc: false,
    stylistic: { semi: false, quotes: 'single' },
    markdown: false,
    yaml: false,
    jsonc: false,
    ignores: [
      '.agents/**',
      '.scratch/**',
      'archive/**',
      'articles/**',
      '.lazynote/**',
      'dist/**',
    ],
  },
  {
    files: ['**/*.js', '**/*.vue'],
    plugins: { jsdoc },
    settings: {
      jsdoc: { mode: 'typescript' },
    },
    rules: {
      'jsdoc/require-jsdoc': [
        'error',
        {
          checkAllFunctionExpressions: true,
          contexts: ['VariableDeclaration'],
          require: {
            ArrowFunctionExpression: true,
            FunctionDeclaration: true,
            FunctionExpression: true,
            MethodDefinition: true,
          },
          exemptEmptyConstructors: false,
          exemptEmptyFunctions: false,
        },
      ],
      'jsdoc/require-tags': [
        'error',
        {
          tags: [
            { context: 'VariableDeclaration', tag: 'type' },
          ],
        },
      ],
      'jsdoc/check-tag-names': 'error',
      'jsdoc/check-types': 'error',
      'jsdoc/valid-types': 'error',
      'jsdoc/check-param-names': 'error',
      'jsdoc/require-param': [
        'error',
        { checkDestructured: false },
      ],
      'jsdoc/require-param-type': 'error',
      'jsdoc/require-param-description': 'error',
      'jsdoc/require-returns': [
        'error',
        { forceRequireReturn: true, forceReturnsWithAsync: true },
      ],
      'jsdoc/require-returns-type': 'error',
      'jsdoc/require-description': [
        'error',
        {
          contexts: [
            'VariableDeclaration',
            'FunctionDeclaration',
            'FunctionExpression',
            'ArrowFunctionExpression',
            'MethodDefinition',
          ],
        },
      ],
      'no-restricted-syntax': [
        'error',
        {
          selector: 'ImportDeclaration[source.value=/^(react|react-dom|lucide-react)(\\/|$)/]',
          message:
            'Use Vue and static Carbon icon classes; React and icon components are not part of this stack.',
        },
      ],
    },
  },
  {
    files: ['src/server.js'],
    rules: {
      'no-console': [
        'error',
        {
          allow: ['log', 'warn', 'error'],
        },
      ],
    },
  },
)
