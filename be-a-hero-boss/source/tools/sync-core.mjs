// 원본 전투 규칙(core.js)을 한 글자도 바꾸지 않고 ES 모듈 껍데기 안에 넣습니다.
// 사용법: node tools/sync-core.mjs <원본 core.js>
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const BEGIN = '// --- 원본 core.js 시작 ---\n';
export const END = '// --- 원본 core.js 끝 ---\n';
const TARGET = path.resolve(import.meta.dirname, '../src/sim/core.js');

const NAMES = ['ARENA', 'PATTERNS', 'ATTACKS', 'PARRY', 'BOSS_ATTACKS', 'BOSS_HEALTH', 'createBattle', 'stepBattle'];

// check-battle.mjs가 표식만 가져다 쓸 때는 파일을 고치지 않습니다.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
    const ORIGINAL = await readFile(process.argv[2], 'utf8');
    const TEXT = [
        '// tools/sync-core.mjs가 만든 파일입니다. 전투 규칙은 원본 프로젝트의 core.js에서만 고칩니다.\n',
        'const module = undefined;\n',
        BEGIN,
        ORIGINAL.endsWith('\n') ? ORIGINAL : `${ORIGINAL}\n`,
        END,
        `export const { ${NAMES.join(', ')} } = globalThis.Bearo;\n`,
    ].join('');
    await writeFile(TARGET, TEXT);
    console.log(`core.js ${ORIGINAL.length}자를 그대로 넣었습니다`);
}
