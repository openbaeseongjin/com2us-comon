import JS from '@eslint/js';
import html from 'eslint-plugin-html';
import GLOBALS from 'globals';

export default [
    { linterOptions: { noInlineConfig: true } },
    {
        ignores: [
            'dist/**',
            'release/**',
            'artifacts/**',
            'vendor/**',
            'assets/**',
            '**/*.min.js',
            '**/*.{gen,generated}.{js,mjs}',
        ],
    },
    {
        files: ['**/*.{js,mjs,html,htm}'],
        rules: {
            ...JS.configs.recommended.rules,
            'prefer-const': ['error', { ignoreReadBeforeAssign: true }],
            'no-var': 'error',
            curly: ['error', 'all'],
            eqeqeq: ['error', 'always', { null: 'ignore' }],
            'no-unused-vars': ['error', { ignoreRestSiblings: true, args: 'all', argsIgnorePattern: '^_' }],
        },
    },
    { files: ['**/*.{html,htm}'], plugins: { html }, languageOptions: { globals: GLOBALS.browser } },
    { files: ['src/**/*.{js,mjs}'], ignores: ['src/sim/**'], languageOptions: { globals: GLOBALS.browser } },
    { files: ['tools/**/*.{js,mjs}', '*.config.js'], languageOptions: { globals: GLOBALS.node } },
    // Chrome에서 실행하는 오디오 인코딩 함수만 이 세 전역을 사용한다.
    {
        files: ['tools/export-music.mjs'],
        languageOptions: {
            globals: { AudioData: 'readonly', AudioEncoder: 'readonly', OfflineAudioContext: 'readonly' },
        },
    },
    {
        // 전투 실행부는 Worker에서 돌고, 화면과 저장소를 모릅니다.
        files: ['src/sim/**/*.{js,mjs}'],
        languageOptions: { globals: GLOBALS.worker },
        rules: {
            'no-restricted-globals': ['error', 'document', 'window', 'localStorage'],
            'no-restricted-imports': ['error', { patterns: ['three', '**/view/**'] }],
        },
    },
];
