// PR에서 바뀐 파일만 검사한다. Git이 저장한 내용을 읽어 Windows의 자동 줄바꿈 변환을 피한다.
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { ESLint } from 'eslint';
import * as prettier from 'prettier';

const base = process.env.BASE_SHA;
if (!/^[a-f0-9]{40}$/i.test(base ?? '')) {
    throw new Error('BASE_SHA에 비교할 커밋의 전체 SHA를 지정하세요.');
}
const source = path.resolve(import.meta.dirname, '..');
const root = path.resolve(source, '../..');
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
const files = git('diff', '--name-only', '-z', '--diff-filter=ACMR', base, 'HEAD').split('\0').filter(Boolean);
const options = JSON.parse(git('show', 'HEAD:be-a-hero-boss/source/.prettierrc'));
const eslint = new ESLint({ cwd: source });
const results = [];
const unformatted = [];
let count = 0;
for (const file of files) {
    if (file === 'be-a-hero-boss/be-a-hero-boss.html' || !/\.(?:m?js|html?|json|css|md|markdown)$/i.test(file)) {
        continue;
    }
    const filepath = path.join(root, file);
    const inSource = file.startsWith('be-a-hero-boss/source/');
    if (
        inSource &&
        (await prettier.getFileInfo(filepath, { ignorePath: path.join(source, '.prettierignore') })).ignored
    ) {
        continue;
    }
    const text = git('show', 'HEAD:' + file);
    if (!(await prettier.check(text, { ...options, filepath }))) {
        unformatted.push(file);
    }
    if (inSource && /\.(?:m?js|html?)$/i.test(file)) {
        results.push(...(await eslint.lintText(text, { filePath: filepath })));
    }
    count++;
}
console.log(`변경 파일 ${count}개 검사`);
if (unformatted.length) {
    console.error('Prettier 형식 확인 필요', unformatted);
}
const formatter = await eslint.loadFormatter();
console.log(await formatter.format(results));
if (unformatted.length || results.some((r) => r.errorCount)) {
    process.exitCode = 1;
}
