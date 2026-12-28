import { chromium } from 'playwright-core';
import fs from 'node:fs';

const BASE = process.env.BASE || 'http://127.0.0.1:8099';
const OUT = '/downloads/sada';
fs.mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch({
  executablePath: '/usr/bin/google-chrome',
  headless: true,
  args: [
    '--no-sandbox', '--disable-dev-shm-usage',
    '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream',
    '--autoplay-policy=no-user-gesture-required',
    '--disable-features=WebRtcHideLocalIpsWithMdns',
  ],
});

const errors = [];
async function newPage(viewport, dsf = 2, label = '') {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: dsf, permissions: ['microphone'], locale: 'en-US' });
  const page = await ctx.newPage();
  page.on('console', (m) => { if (m.type() === 'error') errors.push(label + ': ' + m.text()); });
  page.on('pageerror', (e) => errors.push(label + ' pageerror: ' + e.message));
  await page.goto(BASE);
  await page.waitForTimeout(600);
  page._cdp = await ctx.newCDPSession(page);
  return page;
}
async function shot(page, name) {
  const { data } = await page._cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true });
  fs.writeFileSync(OUT + '/' + name, Buffer.from(data, 'base64'));
}
async function joinAs(page, name, room) {
  await page.fill('#name-input', name);
  await page.fill('#room-input', room);
  await page.click('#join-btn');
  await page.waitForSelector('#call-screen:not([hidden])', { timeout: 15000 });
}
const waitConnected = (page, n) => page.waitForFunction(
  (want) => document.querySelectorAll('.tile[data-state="connected"]').length >= want, n, { timeout: 30000 });
const stats = (page) => page.evaluate(() => ({
  bitrate: document.getElementById('s-bitrate').textContent,
  rtt: document.getElementById('s-rtt').textContent,
  jitter: document.getElementById('s-jitter').textContent,
  loss: document.getElementById('s-loss').textContent,
  codec: document.getElementById('s-codec').textContent,
  tiles: document.querySelectorAll('.tile').length,
  muted: [...document.querySelectorAll('.tile')].map((t) => t.dataset.muted || 'false'),
  states: [...document.querySelectorAll('.tile')].map((t) => t.dataset.state),
}));

const dJoin = await newPage({ width: 1440, height: 900 }, 2, 'dJoin');
await dJoin.fill('#name-input', 'Mohammed');
await dJoin.fill('#room-input', 'ATLAS-24');
await dJoin.waitForTimeout(500);
await shot(dJoin, 'join-desktop.png');

const pJoin = await newPage({ width: 390, height: 844 }, 2, 'pJoin');
await pJoin.fill('#name-input', 'Mohammed');
await pJoin.fill('#room-input', 'ATLAS-K7Q');
await pJoin.waitForTimeout(500);
await shot(pJoin, 'join-phone.png');
await pJoin.context().close();

const p1 = await newPage({ width: 1440, height: 900 }, 2, 'p1');
const p2 = await newPage({ width: 1024, height: 720 }, 1, 'p2');
const p3 = await newPage({ width: 1024, height: 720 }, 1, 'p3');
const p4 = await newPage({ width: 1024, height: 720 }, 1, 'p4');
await joinAs(p1, 'Mohammed', 'ATLAS-24');
await joinAs(p2, 'Yassine', 'ATLAS-24');
await joinAs(p3, 'Salma', 'ATLAS-24');
await joinAs(p4, 'Hamza', 'ATLAS-24');
await waitConnected(p1, 4);
await p3.click('#mic-btn');
await p1.waitForTimeout(9000);
await shot(p1, 'call-desktop.png');
const s1 = await stats(p1);
await p1.click('#stats-toggle');
await p1.waitForTimeout(2000);
await shot(p1, 'stats-desktop.png');
const s1b = await stats(p1);
await p1.click('#stats-toggle');
await p1.waitForTimeout(600);

await p3.context().close();
await p4.context().close();
await p1.waitForTimeout(3000);
await p1.click('#mic-btn');
await p1.waitForTimeout(1200);
await shot(p1, 'call-desktop-2.png');
const s1c = await stats(p1);
await p1.context().close();
await p2.context().close();

const phone = await newPage({ width: 390, height: 844 }, 2, 'phone');
const q2 = await newPage({ width: 1024, height: 720 }, 1, 'q2');
const q3 = await newPage({ width: 1024, height: 720 }, 1, 'q3');
const q4 = await newPage({ width: 1024, height: 720 }, 1, 'q4');
await joinAs(phone, 'Mohammed', 'ATLAS-K7Q');
await joinAs(q2, 'Yassine', 'ATLAS-K7Q');
await joinAs(q3, 'Salma', 'ATLAS-K7Q');
await joinAs(q4, 'Hamza', 'ATLAS-K7Q');
await waitConnected(phone, 4);
await phone.waitForTimeout(8000);
await shot(phone, 'call-phone.png');
const s2 = await stats(phone);
await phone.click('#stats-btn');
await phone.waitForTimeout(2000);
await shot(phone, 'stats-phone.png');
const s2b = await stats(phone);

console.log(JSON.stringify({ desktop4: s1, desktopStats: s1b, desktop2: s1c, phone4: s2, phoneStats: s2b, errors }, null, 2));
await browser.close();
