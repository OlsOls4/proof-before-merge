'use strict';
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const assert = require('node:assert/strict');
const BASE = 'http://127.0.0.1:5489';
const token = process.env.CREW_TEST_TOKEN;
if (!token) throw Error('Missing scratch host token');
(async () => {
  const browser = await chromium.launch({executablePath:process.env.CHROME_FOR_TESTING,headless:true});
  try {
    const context = await browser.newContext({serviceWorkers:'block'});
    await context.route('**/*', r => r.request().url().startsWith(BASE + '/') ? r.continue() : r.abort());
    const page = await context.newPage();
    await page.goto(BASE + '/?token=' + encodeURIComponent(token), {waitUntil:'domcontentloaded'});
    await page.waitForURL(url => !url.searchParams.has('token'), {timeout:10000});
    await page.locator('body').waitFor({state:'visible'});
    const app = '/apps/proof-before-merge';
    const status = await page.evaluate(async () => (await fetch('/api/apps')).status);
    if(status !== 200) throw Error('Local Crew app inventory status: '+status);
    await page.goto(BASE + app, {waitUntil:'domcontentloaded'});
    await page.getByRole('heading',{name:'Proof Before Merge'}).waitFor({timeout:15000});
    const skip = page.getByRole('button',{name:'Skip all'});
    if (await skip.isVisible()) await skip.click();
    const focus = page.getByRole('region',{name:'Investigate first'});
    await focus.getByText('demo/export.writes-csv-header',{exact:true}).waitFor();
    assert.match(await focus.innerText(), /Unverified[\s\S]*Base passed.*candidate missing/);
    const sent=[];
    page.on('request',req => {if (req.method()==='POST' && /^\/api\/chat(?:\/|$)/.test(new URL(req.url()).pathname)) sent.push(new URL(req.url()).pathname);});
    const draft = await page.getByLabel('Draft message').innerText();
    assert.match(draft, /demo\/export\.writes-csv-header/);
    await page.getByRole('button',{name:/Open draft in chat/}).click();
    await page.waitForFunction(expected => [...document.querySelectorAll('textarea,[contenteditable=true]')].some(el => (el.value ?? el.innerText ?? '').includes(expected)), 'demo/export.writes-csv-header', {timeout:15000});
    assert.ok(sent.every(path => path === '/api/chat/slots'), 'only draft-slot creation is permitted; no message request');
    console.log('PASS actual Crew 0.13.1: false-green missing check identified; exact evidence present in unsent composer; no message request (draft-slot setup only).');
  } finally { await browser.close(); }
})().catch(e => { console.error(String(e.message).replaceAll(token, '[REDACTED]')); process.exitCode=1; });
