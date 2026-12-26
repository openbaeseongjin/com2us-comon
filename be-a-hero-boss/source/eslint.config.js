import JS from '@eslint/js';
import GLOBALS from 'globals';

export default [
    // core.js는 기존 코드 스타일을 유지합니다.
    { ignores: ['dist/**', 'release/**', 'vendor/**', 'src/sim/core.js'] },
    {
        files: ['**/*.{js,mjs}'],
        rules: {
            ...JS.configs.recommended.rules,
            'prefer-const': ['error', { ignoreReadBeforeAssign: true }],
            'no-var': 'error',
            curly: ['error', 'all'],
            eqeqeq: ['error', 'always', { null: 'ignore' }],
            'no-unused-vars': ['error', { ignoreRestSiblings: true, args: 'all', argsIgnorePattern: '^_' }],
            'max-statements-per-line': ['error', { max: 1 }],
        },
    },
    { files: ['src/**/*.js'], languageOptions: { globals: GLOBALS.browser } },
    { files: ['tools/**/*.mjs', '*.config.js'], languageOptions: { globals: GLOBALS.node } },
    {
        // 전투 실행부는 Worker에서 돌고, 화면과 저장소를 모릅니다.
        files: ['src/sim/**/*.js'],
        languageOptions: { globals: GLOBALS.worker },
        rules: {
            'no-restricted-globals': ['error', 'document', 'window', 'localStorage'],
            'no-restricted-imports': ['error', { patterns: ['three', '**/view/**'] }],
        },
    },
];
