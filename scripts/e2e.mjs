// Headless smoke test using the locally installed Chrome. Usage: node scripts/e2e.mjs <url> <outdir>
import { chromium } from 'playwright-core';
const [url, out] = process.argv.slice(2);
const browser = await chromium.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
const errors = [];
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
await page.goto(url);
await page.locator('input[type=file]').setInputFiles(['public/_test/a.jpg', 'public/_test/b.jpg']);
await page.waitForSelector('.img-item');
await page.waitForFunction(() => !document.body.innerText.includes('불러오는 중'), null, { timeout: 60000 });
await page.screenshot({ path: out + '/s1_loaded.png' });
let t = Date.now();
await page.getByText('전체 분석').click();
await page.waitForFunction(() => document.querySelectorAll('.img-meta').length === 2 && [...document.querySelectorAll('.img-meta')].every((e) => e.textContent.includes('n=')), null, { timeout: 240000 });
console.log('batch analysis ms', Date.now() - t);
console.log([...await page.locator('.img-meta').allInnerTexts()].join(' | '));
console.log('calib:', await page.locator('.calib-info').innerText());
console.log('hero (model):', await page.locator('.hero').innerText());
console.log('model panel:', await page.locator('section', { hasText: '단면 모델' }).innerText());
for (const v of ['fwhm', 'cylinder', 'ribbon', 'model']) {
  await page.locator('aside.right select').first().selectOption(v);
  console.log(`hero (${v}):`, (await page.locator('.hero').innerText()).replace(/\n/g, ' '));
}
await page.screenshot({ path: out + '/s2_analyzed.png' });
// zoom in on the center with wheel
const c = page.locator('.viewer canvas');
const box = await c.boundingBox();
await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
for (let i = 0; i < 6; i++) await page.mouse.wheel(0, -300);
await page.waitForTimeout(300);
await page.screenshot({ path: out + '/s3_zoom.png' });
// click tool on a point
await page.keyboard.press('c');
await page.mouse.click(box.x + box.width / 2 + 40, box.y + box.height / 2 + 10);
await page.waitForTimeout(800);
console.log('after click:', await page.locator('.legend').innerText());
console.log('selected:', (await page.locator('.selected').count()) ? await page.locator('.selected').innerText() : 'none');
// line tool
await page.keyboard.press('l');
await page.mouse.move(box.x + 300, box.y + 300); await page.mouse.down();
await page.mouse.move(box.x + 330, box.y + 310, { steps: 5 }); await page.mouse.up();
console.log('after line:', await page.locator('.legend').innerText());
// erase
await page.keyboard.press('e');
await page.mouse.move(box.x + 100, box.y + 100); await page.mouse.down();
await page.mouse.move(box.x + 400, box.y + 400, { steps: 5 }); await page.mouse.up();
await page.waitForTimeout(200);
console.log('after erase:', await page.locator('.legend').innerText());
await page.keyboard.press('Control+z');
await page.waitForTimeout(200);
console.log('after undo:', await page.locator('.legend').innerText());
await page.getByText('전체', { exact: true }).click();
console.log('hero all:', await page.locator('.hero').innerText());
const [dl] = await Promise.all([page.waitForEvent('download'), page.getByText('이미지·그룹별 요약 CSV').click()]);
await dl.saveAs(out + '/summary.csv');
await page.screenshot({ path: out + '/s4_final.png' });
console.log('errors:', errors.length ? errors : 'none');
await browser.close();
