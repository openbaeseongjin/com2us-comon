import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.COMON_PLAYWRIGHT_MODULE || 'playwright');
const BROWSER = await chromium.launch({ headless: true, args: ['--disable-gpu', '--mute-audio'] });
try {
    const PAGE = await BROWSER.newPage({ viewport: { width: 1100, height: 500 }, acceptDownloads: true });
    await PAGE.route('http://localhost:5191/research-focus-fixture', (route) =>
        route.fulfill({
            status: 200,
            contentType: 'text/html',
            body: `<!doctype html><canvas id="stage" style="width:800px;height:350px;position:absolute;top:100px"></canvas>
<button id="legacy" style="position:absolute;bottom:5px">Legacy focus</button>
<script type="module">
import { HumanDemoRecorder } from '/src/research/human-demo-recorder.js';
import { ActionState, createDOMInput } from '/vendor/gamekit/input.js';
const state = new ActionState();
createDOMInput({target:document.querySelector('#stage'),state,keys:{KeyW:'up',KeyD:'right'},pointerButtons:{0:'primary'}});
const recorder=new HumanDemoRecorder({pace:10,build:'fixture-only'});
recorder.mount(intent=>{ if(intent==='pause')recorder.clock(true); else if(intent==='resume')recorder.clock(false); });
for(let i=1;i<=2;i++)recorder.receive({matchId:'fixture-'+i,identity:{seed:i},preTick:0,tick:1,winner:null});
globalThis.held=(action)=>state.sampleInto(action,{}).held;
</script>`,
        }),
    );
    await PAGE.goto('http://localhost:5191/research-focus-fixture');
    await PAGE.waitForFunction(() => typeof globalThis.held === 'function');
    await PAGE.locator('#legacy').click();
    assert.equal(await PAGE.evaluate(() => globalThis.document.activeElement.id), 'legacy');
    await PAGE.keyboard.down('w');
    assert.equal(await PAGE.evaluate(() => globalThis.held('up')), false, 'unfixed focus excludes game input');
    await PAGE.keyboard.up('w');
    await PAGE.locator('#legacy').evaluate((button) => button.blur());
    for (const [BUTTON, KEY, ACTION] of [
        ['Pause clock', 'w', 'up'],
        ['Step 1 tick', 'd', 'right'],
        ['Resume clock', 'w', 'up'],
    ]) {
        await PAGE.getByRole('button', { name: BUTTON }).click();
        assert.equal(await PAGE.evaluate(() => globalThis.document.activeElement.tagName), 'BODY', BUTTON);
        await PAGE.keyboard.down(KEY);
        assert.equal(
            await PAGE.evaluate((action) => globalThis.held(action), ACTION),
            true,
            BUTTON + ' keeps keyboard',
        );
        await PAGE.keyboard.up(KEY);
    }
    const SELECT = PAGE.getByRole('combobox');
    await SELECT.selectOption('fixture-1');
    assert.equal(await PAGE.evaluate(() => globalThis.document.activeElement.tagName), 'BODY');
    await SELECT.focus();
    await PAGE.locator('#stage').click({ position: { x: 400, y: 160 } });
    assert.equal(await PAGE.evaluate(() => globalThis.document.activeElement.tagName), 'BODY');
    await PAGE.keyboard.down('d');
    assert.equal(await PAGE.evaluate(() => globalThis.held('right')), true);
    await PAGE.keyboard.up('d');
    const DOWNLOAD = PAGE.waitForEvent('download');
    await PAGE.getByRole('button', { name: 'Download JSONL' }).click();
    await (await DOWNLOAD).cancel();
    assert.equal(await PAGE.evaluate(() => globalThis.document.activeElement.tagName), 'BODY');
    await PAGE.keyboard.down('w');
    assert.equal(await PAGE.evaluate(() => globalThis.held('up')), true);
    await PAGE.keyboard.up('w');
    console.log(
        'Native Chromium GameKit input regression: legacy button blocked W, research pause/step/resume/select/download all restore W/D PASS',
    );
} finally {
    await BROWSER.close();
}
