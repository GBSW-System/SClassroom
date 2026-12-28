// The browser is routed only to the private classroom container. The probe supplies synthetic credentials.
const { chromium } = require('playwright');
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const assert = require('node:assert/strict');
const [docker, ...args] = process.argv.slice(2);
if (docker !== 'docker' || !args.includes('compose')) throw Error('Run through learning.py --browser');
const relay = spawn(docker, [...args, 'exec', '-T', 'probe', 'python', '-u', '/learning/relay.py'], {
    stdio: ['pipe', 'pipe', 'inherit'],
});
const pending = [];
createInterface({ input: relay.stdout }).on('line', (line) => pending.shift()(JSON.parse(line)));
const base = 'http://127.0.0.1:8083/api/scl/';
async function smoke(browser, teacher) {
    const page = await browser.newPage({
        viewport: teacher ? { width: 1280, height: 820 } : { width: 390, height: 840 },
    });
    page.setDefaultTimeout(10000);
    const failures = [];
    page.on('pageerror', (err) => failures.push(err.message));
    await page.route('**/*', async (route) => {
        const req = route.request(),
            url = new URL(req.url());
        if (!req.url().startsWith(base)) return route.abort();
        const headers = Object.fromEntries(
            Object.entries(req.headers()).filter(([key]) =>
                ['content-type', 'authorization', 'x-teaching', 'x-exam-token'].includes(key),
            ),
        );
        const response = await new Promise((resolve) => {
            pending.push(resolve);
            relay.stdin.write(
                JSON.stringify({
                    method: req.method(),
                    path: url.pathname + url.search,
                    headers,
                    body: req.postData(),
                }) + '\n',
            );
        });
        if (response.status >= 400) failures.push(url.pathname + ' ' + response.status);
        await route.fulfill({ ...response, body: Buffer.from(response.body, 'base64') });
    });
    try {
        await page.goto(base);
        if (teacher) await page.locator('input[value=teacher]').check({ force: true });
        await page.fill('[name=loginId]', 'test');
        await page.fill('[name=password]', 'placeholder');
        await page.click('#signin button[type=submit]');
        await page.locator('#main').getByText('Math', { exact: true }).first().click();
        await page.locator('#main').getByText('Quiz', { exact: true }).first().waitFor();
        await page.locator('#main a[href$="/grades"]').first().click();
        const cards = page
            .locator('#main .panel')
            .filter({ has: page.getByText('활동별 성적', { exact: true }) });
        await (teacher ? cards.filter({ hasText: 'student ·' }) : cards)
            .first()
            .getByText('활동별 성적')
            .click();
        await page.locator('dialog').getByText('Quiz', { exact: true }).first().waitFor();
        const visible = await page.locator('dialog').innerText();
        assert.equal(visible.includes('only-first'), teacher);
        assert.deepEqual(failures, []);
        console.log(teacher ? 'Teacher' : 'Student', 'live Chromium login, course and gradebook OK');
    } finally {
        if (failures.length) console.error(failures);
        await page.close();
    }
}
(async () => {
    const browser = await chromium.launch();
    try {
        await smoke(browser, true);
        await smoke(browser, false);
    } finally {
        await browser.close();
    }
})()
    .catch((error) => {
        console.error(error);
        process.exitCode = 1;
    })
    .finally(() => relay.stdin.end());
