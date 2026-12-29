const assert = require('node:assert/strict');
const fs = require('node:fs');
const { chromium } = require('@playwright/test');

(async () => {
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-webgl'] });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, acceptDownloads: true });
    page.setDefaultTimeout(60000);
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.route('https://updates.theatrejs.com/**', (route) => route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*' } }));
    await page.goto(`${process.env.BASE_URL || 'http://127.0.0.1:4173/'}?theatre=1`, { waitUntil: 'networkidle' });
    await page.locator('#theatrejs-studio-root').waitFor();
    await page.getByRole('button', { name: /^Begin/ }).click();
    await page.locator('.intro').waitFor();
    await page.keyboard.press('x');
    await page.locator('.world-fallback.is-hidden').waitFor();
    await page.keyboard.press('Escape');
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export choreography JSON', exact: true }).click();
    const file = await download;
    await file.saveAs('/tmp/preserve-production-choreography.json');
    const state = JSON.parse(fs.readFileSync('/tmp/preserve-production-choreography.json', 'utf8'));
    assert.ok(state.sheetsById.Locomotion.sequence.tracksByObject.Gait);
    assert.ok(state.sheetsById['Attack One'].sequence.tracksByObject.Events);
    assert.deepEqual(errors, []);
    console.log('Production authoring mode loads Studio and downloads complete gait/event JSON.');
  } finally { await browser.close(); }
})().catch((error) => { console.error(error); process.exitCode = 1; });