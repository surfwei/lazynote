import vue from 'eslint-plugin-vue'
import jsdoc from 'eslint-plugin-jsdoc'
import globals from 'globals'

export default [
  {
    ignores: [
      '.agents/**',
      '.scratch/**',
      'archive/**',
      'articles/**',
      '.lazynote/**',
      'dist/**',
      'release/**',
      'public/vendor/**',
    ],
  },
  ...vue.configs['flat/essential'],
  {
    languageOptions: {
      globals: { ...globals.browser, ...globals.node, Bun: 'readonly' },
    },
    rules: {
      'no-undef': 'error',
      'no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      'no-unreachable': 'error',
      'no-dupe-args': 'error',
      'no-dupe-keys': 'error',
      'valid-typeof': 'error',
      'no-unsafe-finally': 'error',
    },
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
            'Use Vue and local static Carbon icons; React and icon components are not part of this stack.',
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
]
