import { chromium } from 'playwright-core';
const BASE = process.env.BASE || 'http://127.0.0.1:8096';
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true,
  args: ['--no-sandbox','--disable-dev-shm-usage','--use-fake-ui-for-media-stream','--use-fake-device-for-media-stream'] });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function open(name, uid, width = 1100, height = 800) {
  const ctx = await browser.newContext({ viewport: { width, height }, permissions: ['microphone'] });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.log('[' + name + ']', e.message));
  await page.goto(BASE + '/demo.html?name=' + name + '&uid=' + uid, { timeout: 30000 });
  return page;
}
const presence = (p) => p.evaluate(() => window.__people || []);
const records = (p) => p.evaluate(() => window.__records);

// The demo keeps its own copy of presence in a closure; read the DOM instead.
const seen = (p) => p.evaluate(() => [...document.querySelectorAll('#people li span')].map((s) => s.textContent));

const a = await open('Alpha', 'host-a');
const b = await open('Beta', 'host-b');
await wait(2500);
const presenceA = await seen(a);
const presenceB = await seen(b);

// 1. A calls B by host id, B accepts, A hangs up after a moment.
await a.evaluate(() => window.calls.call({ id: 'host-b', name: 'Beta' }));
await b.waitForSelector('[data-el="incoming"]:not([hidden])', { timeout: 15000 });
const incomingShown = await b.evaluate(() => !document.querySelector('[data-el="incoming"]').hidden);
await b.click('[data-act="accept"]');
await a.waitForSelector('[data-el="screen"]:not([hidden])', { timeout: 20000 }).catch(() => {});
const connected = await a.waitForFunction(() => document.querySelectorAll('.atlas-tile[data-state="connected"]').length >= 2, null, { timeout: 25000 }).then(() => true).catch(() => false);
await wait(1500);
await a.click('[data-act="hangup"]');
await wait(800);
const answeredRecords = await records(a);
const stateAfterHangup = await a.evaluate(() => window.calls.state);

// 2. A calls somebody who is not connected: must be failed, not answered.
await a.evaluate(() => window.calls.call({ id: 'host-nobody', name: 'Nobody' }).catch((e) => e.message));
await wait(1500);
const offlineRecords = (await records(a)).slice(answeredRecords.length);
const offlineState = await a.evaluate(() => window.calls.state);

// 3. A calls B, A cancels before an answer: cancelled.
await a.evaluate(() => window.calls.call({ id: 'host-b', name: 'Beta' }));
await b.waitForSelector('[data-el="incoming"]:not([hidden])', { timeout: 15000 });
await a.click('[data-act="cancel"]');
await wait(1000);
const cancelledRecords = (await records(a)).slice(answeredRecords.length + offlineRecords.length);

// 4. A calls B, B declines: declined.
await a.evaluate(() => window.calls.call({ id: 'host-b', name: 'Beta' }));
await b.waitForSelector('[data-el="incoming"]:not([hidden])', { timeout: 15000 });
await b.click('[data-act="decline"]');
await wait(1200);
const declinedRecords = (await records(a)).slice(answeredRecords.length + offlineRecords.length + cancelledRecords.length);

console.log(JSON.stringify({
  presenceA, presenceB, incomingShown, connected, stateAfterHangup,
  answered: answeredRecords, offline: offlineRecords, offlineState,
  cancelled: cancelledRecords, declined: declinedRecords,
}, null, 2));
await browser.close();
