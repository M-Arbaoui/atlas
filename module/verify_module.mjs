import { chromium } from 'playwright-core';
const BASE = process.env.BASE || 'http://127.0.0.1:8096';
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true,
  args: ['--no-sandbox','--disable-dev-shm-usage','--use-fake-ui-for-media-stream','--use-fake-device-for-media-stream'] });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function open(name, width = 1200, height = 820) {
  const ctx = await browser.newContext({ viewport: { width, height }, permissions: ['microphone'], deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.log('[' + name + ']', e.message));
  page.on('console', (m) => { const t = m.text(); if (/atlas|error/i.test(t)) console.log('[' + name + ']', t); });
  const lang = process.env.LANG_FR === name ? '&lang=fr' : '';
  await page.goto(BASE + '/demo.html?name=' + name + lang, { timeout: 30000 });
  return page;
}
const a = await open('Alpha');
const b = await open('Beta', 390, 844);
await wait(2500);
const seen = await a.evaluate(() => [...document.querySelectorAll('#people li span')].map((s) => s.textContent));
await a.click('#people li button');
await b.waitForSelector('[data-el="incoming"]:not([hidden])', { timeout: 15000 });
const incoming = await b.textContent('[data-el="incoming-name"]');
const incomingText = await b.evaluate(() => ({
  kicker: document.querySelector('[data-el="incoming-kicker"]').textContent,
  note: document.querySelector('[data-el="incoming-note"]').textContent,
  accept: document.querySelector('[data-el="accept"]').textContent,
  decline: document.querySelector('[data-el="decline"]').textContent,
  ringMute: document.querySelector('[data-act="ring-mute"]').textContent,
}));
const callerText = await a.evaluate(() => ({
  kicker: document.querySelector('[data-el="calling-kicker"]').textContent,
  cancel: document.querySelector('[data-el="cancel"]').textContent,
}));
await b.screenshot({ path: '/downloads/sada/module-incoming-phone.png' });
await b.click('[data-act="accept"]');
await a.waitForSelector('[data-el="screen"]:not([hidden])', { timeout: 20000 }).catch(() => {});
await b.waitForSelector('[data-el="screen"]:not([hidden])', { timeout: 20000 }).catch(() => {});
const connected = await a.waitForFunction(() => document.querySelectorAll('.atlas-tile[data-state="connected"]').length >= 2, null, { timeout: 30000 }).then(() => true).catch(() => false);
await a.click('[data-act="stats"]');
await wait(4000);
const stats = await a.evaluate(() => ({
  inKbps: document.querySelector('[data-el="s-in"]').textContent,
  outKbps: document.querySelector('[data-el="s-out"]').textContent,
  rtt: document.querySelector('[data-el="s-rtt"]').textContent,
  loss: document.querySelector('[data-el="s-loss"]').textContent,
  path: document.querySelector('[data-el="s-path"]').textContent,
  quality: document.querySelector('[data-el="quality"]').dataset.q,
  tiles: [...document.querySelectorAll('.atlas-tile')].map((t) => t.dataset.state),
  state: window.calls.state,
}));
await a.screenshot({ path: '/downloads/sada/module-call-desktop.png' });
await b.screenshot({ path: '/downloads/sada/module-call-phone.png' });
await a.click('[data-act="hangup"]');
await wait(800);
const ended = await a.evaluate(() => ({ state: window.calls.state, screenHidden: document.querySelector('[data-el="screen"]').hidden }));
console.log(JSON.stringify({ seen, incoming, incomingText, callerText, connected, stats, ended }, null, 2));
await browser.close();
