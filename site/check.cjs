// Browser check for index.html. Run: node site/check.cjs (needs Playwright with Chromium)
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { chromium } = require('playwright');
const html = fs.readFileSync(__dirname + '/index.html', 'utf8');
const URL_ = 'http://site.test/?src=instagram';

async function open(browser, { form = '', stats = '', ...ctx } = {}) {
  const context = await browser.newContext({ viewport: { width: 390, height: 740 }, ...ctx });
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  page.logs = []; page.sent = []; page.status = 200;
  page.on('console', m => page.logs.push(m.text()));
  page.on('pageerror', e => assert.fail(e));
  await page.route('**/*', async r => {
    const u = r.request().url();
    if (u.startsWith('http://site.test/')) return r.fulfill({ contentType: 'text/html', body: html.replace("FORM_ENDPOINT = ''", `FORM_ENDPOINT = '${form}'`).replace("ANALYTICS_ENDPOINT = ''", `ANALYTICS_ENDPOINT = '${stats}'`) });
    page.sent.push([u, r.request().postData()]);
    return r.fulfill({ status: page.status, headers: { 'access-control-allow-origin': '*' }, body: '{}' });
  });
  await page.goto(URL_);
  return page;
}
const events = page => page.logs.filter(l => l.includes('event')).join('\n');

const tests = {
  async 'simulation rules hold for 14 days'(b) {
    const p = await open(b);
    const res = await p.evaluate(() => Object.entries(PLANTS).flatMap(([k, pl]) => [[], [250], [100, 300]].map(refills => ({ k, use: pl.use, at: pl.at, start: pl.start, refills, d: simulate(pl, refills) }))));
    for (const { k, use, at, start, refills, d } of res) {
      let given = 0;
      assert.equal(d.length, 337);
      d.forEach((o, h) => {
        given += o.dose;
        assert(o.dose <= 40 && o.tank >= 0 && o.tank <= 700 && o.soil >= 0 && o.soil <= 100, `${k} hour ${h}`);
        assert(d.slice(Math.max(0, h - 23), h + 1).reduce((s, x) => s + x.dose, 0) <= 150, `${k} daily cap, hour ${h}`);
        if (o.dose) assert(o.soil - o.dose / 8 < at, `${k} watered above its threshold`);
        if (h && !o.tank && !d[h - 1].tank && d[h - 1].soil) assert(o.soil < d[h - 1].soil, `${k} must keep drying when empty`);
      });
      if (!refills.length) {
        assert.equal(Math.round(d[336].tank), 700 - given);
        if (d[336].tank) assert(Math.abs(start * 8 + given - use * 14 - d[336].soil * 8) < 1, `${k} water balance`);
        const at_ = f => { const i = d.findIndex(f); return i < 0 ? 'never' : 'day ' + (i / 24).toFixed(1); };
        console.log(`  ${k}: first dose ${at_(o => o.dose)}, low ${at_(o => o.tank <= 100)}, empty ${at_(o => !o.tank)}, end soil ${d[336].soil.toFixed(0)}% tank ${d[336].tank} ml`);
      }
    }
  },
  async 'plays through 14 days, then refills'(b) {
    const p = await open(b);
    await p.locator('text=Peace lily').first().click();
    await p.click('#play');
    await p.waitForFunction(() => document.getElementById('play').textContent === 'Play again', null, { timeout: 40000 });
    assert.equal(await p.textContent('#pTank'), '0 ml');
    assert.match(await p.textContent('#pStat'), /Tank empty/);
    await p.fill('#scrub', '250'); await p.click('#refill');
    assert.equal(await p.textContent('#pTank'), '660 ml'); // full, minus the dose it gives at once
  },
  async 'keyboard: plants, slider, view, dialog focus'(b) {
    const p = await open(b);
    await p.focus('input[value=monstera]'); await p.keyboard.press('ArrowRight');
    assert.equal(await p.textContent('#pName'), 'Snake plant');
    await p.focus('#scrub'); await p.keyboard.press('End');
    assert.match(await p.getAttribute('#scrub', 'aria-valuetext'), /^Day 14, soil \d+%, tank \d+ ml/);
    await p.focus('.seg input'); await p.keyboard.press('ArrowRight');
    assert.match(await p.textContent('#say'), /flat strip/);
    const cta = p.locator('[data-preorder]').first();
    await cta.focus(); await p.keyboard.press('Enter');
    assert(await p.isVisible('#dlg')); await p.keyboard.press('Escape');
    assert(!await p.isVisible('#dlg'));
    assert(await cta.evaluate(e => e === document.activeElement), 'focus returns to the button');
  },
  async 'test mode never pretends to save'(b) {
    const p = await open(b);
    assert(await p.isVisible('#testbar'));
    await p.locator('[data-preorder]').first().click();
    assert(await p.isVisible('#formTest'));
    await p.click('#send'); assert.match(await p.textContent('#err'), /valid email/);
    await p.fill('#email', 'a@example'); await p.click('#send'); assert.match(await p.textContent('#err'), /valid email/);
    await p.fill('#email', 'a@example.com'); await p.click('#send'); assert.match(await p.textContent('#err'), /tick the box/);
    await p.check('#consent'); await p.click('#send');
    assert.match(await p.textContent('#doneH'), /Test mode: nothing was saved/);
    for (const e of ['page_view', 'preorder_click', 'email_submit']) assert(events(p).includes(e), e);
    assert(events(p).includes('instagram')); assert.equal(p.sent.length, 0);
    assert.equal(await p.evaluate(() => document.cookie), '');
  },
  async 'a failed submission keeps the email, a retry works'(b) {
    const p = await open(b, { form: 'http://form.test/', stats: 'http://stats.test/' });
    assert(!await p.isVisible('#testbar'));
    await p.locator('[data-preorder]').last().click();
    await p.fill('#email', 'a@example.com'); await p.check('#consent');
    p.status = 500; await p.click('#send'); await p.waitForSelector('#err:not([hidden])');
    assert.match(await p.textContent('#err'), /was not saved/); assert.equal(await p.inputValue('#email'), 'a@example.com');
    assert(!p.sent.some(s => s[1].includes('email_submit')));
    p.status = 200; await p.click('#send'); await p.waitForSelector('#done:not([hidden])');
    assert.equal(await p.textContent('#doneH'), 'Thank you');
    assert.match(p.sent.filter(s => s[0].includes('form'))[1][1], /a@example\.com[\s\S]*instagram/);
    assert.deepEqual(p.sent.filter(s => s[0].includes('stats')).map(s => JSON.parse(s[1])), ['page_view', 'preorder_click', 'email_submit'].map(event => ({ event, src: 'instagram' })));
  },
  async 'no sideways scroll, reduced motion works'(b) {
    for (const width of [320, 390, 768, 900, 1280, 1920]) {
      const p = await open(b, { viewport: { width, height: 800 }, reducedMotion: 'reduce' });
      assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `overflow at ${width}`);
      if (width === 390) { await p.locator('.seg label').last().click(); assert.match(await p.textContent('#call'), /Rim clip/); }
      await p.context().close();
    }
  },
  async 'hero leaves never cover the headline on desktop'(b) {
    for (const [width, height] of [[900, 700], [1024, 768], [1280, 800], [1440, 900], [1920, 1080]]) {
      const p = await open(b, { viewport: { width, height } });
      const gap = await p.evaluate(() => {
        const r = document.createRange(); r.selectNodeContents(document.querySelector('.hero h1'));
        const text = Math.max(...[...r.getClientRects()].map(q => q.right));
        return Math.min(...[...document.querySelectorAll('#heroArt path')].filter(e => !e.closest('[mask]')).map(e => e.getBoundingClientRect().left)) - text;
      });
      assert(gap > 0, `${width}x${height}: leaf overlaps the headline by ${-gap}px`);
      await p.context().close();
    }
  },
};
(async () => {
  const browser = await chromium.launch();
  const out = await Promise.allSettled(Object.entries(tests).map(async ([n, t]) => { await t(browser); console.log('ok   ' + n); }));
  await browser.close();
  const bad = out.filter(o => o.status === 'rejected');
  bad.forEach(o => console.error('FAIL', o.reason));
  process.exit(bad.length ? 1 : 0);
})();
