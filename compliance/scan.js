// Olympia Detailing compliance scan.
// Usage: node compliance/scan.js <siteDir|baseURL> [outJson]
// With a directory, serves it locally (honors _redirects 200 rewrites).
// With a URL, scans the live site. Needs: playwright, axe-core.
const fs = require('fs'), path = require('path'), http = require('http');
const { chromium } = require('playwright');
const axeSource = fs.readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');

const target = process.argv[2] || '.';
const out = process.argv[3] || 'compliance-report.json';
const OWN = /olympiadetailing\.com$|^localhost$|^127\.0\.0\.1$/;

function serve(dir) {
  const rewrites = {};
  try { fs.readFileSync(path.join(dir, '_redirects'), 'utf8').split('\n').forEach(l => {
    const p = l.trim().split(/\s+/); if (p.length >= 2 && !l.startsWith('#')) rewrites[p[0]] = p[1]; }); } catch {}
  const types = { '.html':'text/html', '.css':'text/css', '.js':'application/javascript', '.webp':'image/webp',
    '.jpg':'image/jpeg', '.png':'image/png', '.svg':'image/svg+xml', '.mp4':'video/mp4', '.woff2':'font/woff2', '.xml':'application/xml', '.txt':'text/plain' };
  return new Promise(res => {
    const s = http.createServer((req, rsp) => {
      let u = decodeURIComponent(req.url.split('?')[0]);
      if (rewrites[u]) u = rewrites[u];
      if (u.endsWith('/')) u += 'index.html';
      const f = path.join(dir, u);
      if (!f.startsWith(path.resolve(dir)) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { rsp.writeHead(404); return rsp.end('nf'); }
      rsp.writeHead(200, { 'content-type': types[path.extname(f)] || 'application/octet-stream' });
      fs.createReadStream(f).pipe(rsp);
    }).listen(0, '127.0.0.1', () => res({ s, base: `http://127.0.0.1:${s.address().port}` }));
  });
}

async function pageList(base, dir) {
  if (dir) return fs.readdirSync(dir).filter(f => f.endsWith('.html')).map(f => '/' + f);
  const xml = await (await fetch(base + '/sitemap.xml')).text();
  return [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map(m => new URL(m[1]).pathname);
}

(async () => {
  const isUrl = /^https?:/.test(target);
  const dir = isUrl ? null : path.resolve(target);
  let srv, base = target.replace(/\/$/, '');
  if (!isUrl) { srv = await serve(dir); base = srv.base; }
  const pages = await pageList(base, dir);
  const browser = await chromium.launch();
  const report = { scanned: new Date().toISOString(), target, pages: {} };
  for (const p of pages) {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const page = await ctx.newPage();
    const third = new Set(), broken = [], consoleErr = [];
    page.on('request', r => { try { const h = new URL(r.url()).hostname; if (h && !OWN.test(h)) third.add(h); } catch {} });
    page.on('response', r => { if (r.status() >= 400 && new URL(r.url()).hostname.match(OWN)) broken.push(`${r.status()} ${r.url()}`); });
    page.on('console', m => { if (m.type() === 'error') consoleErr.push(m.text().slice(0, 200)); });
    const r = { thirdPartyOnLoad: [], axe: [], broken, consoleErr, links: [] };
    try {
      const resp = await page.goto(base + p, { waitUntil: 'networkidle', timeout: 45000 });
      r.status = resp.status();
      if (isUrl) r.headers = resp.headers();
      await page.mouse.wheel(0, 20000); await page.waitForTimeout(1500);
      await page.addScriptTag({ content: axeSource });
      const ax = await page.evaluate(() => axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a','wcag2aa','wcag21a','wcag21aa'] } }));
      r.axe = ax.violations.map(v => ({ id: v.id, impact: v.impact, n: v.nodes.length, help: v.help, sample: v.nodes.slice(0,3).map(n => n.target.join(' ')) }));
      // keyboard: tab 40 times, record focus has a visible indicator
      const noFocus = [];
      for (let i = 0; i < 40; i++) {
        await page.keyboard.press('Tab');
        const f = await page.evaluate(() => { const e = document.activeElement; if (!e || e === document.body) return null;
          const s = getComputedStyle(e); const vis = (s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0) || s.boxShadow !== 'none';
          const rect = e.getBoundingClientRect();
          return { tag: e.tagName, txt: (e.innerText || e.getAttribute('aria-label') || '').trim().slice(0,40), vis, offscreen: rect.width === 0 || rect.height === 0 }; });
        if (f && (!f.vis || f.offscreen)) noFocus.push(f);
      }
      r.keyboardIssues = noFocus;
      r.links = await page.evaluate(() => [...document.querySelectorAll('a[href]')].map(a => a.getAttribute('href')));
      r.text = await page.evaluate(() => document.body.innerText);
    } catch (e) { r.error = String(e).slice(0, 300); }
    r.thirdPartyOnLoad = [...third].sort();
    report.pages[p] = r;
    await ctx.close();
    process.stderr.write(`${p} axe:${r.axe.length} 3p:${r.thirdPartyOnLoad.join(',')}\n`);
  }
  // internal link check
  const internal = new Set();
  for (const r of Object.values(report.pages)) for (const l of r.links || []) {
    if (l.startsWith('/') && !l.startsWith('//')) internal.add(l.split('#')[0].split('?')[0] || '/');
    else if (/^https?:\/\/(www\.)?olympiadetailing\.com/.test(l)) internal.add(new URL(l).pathname);
  }
  report.brokenInternalLinks = [];
  for (const l of internal) { const s = (await fetch(base + l).catch(() => ({ status: 0 }))).status; if (s >= 400 || s === 0) report.brokenInternalLinks.push(`${s} ${l}`); }
  await browser.close(); if (srv) srv.s.close();
  fs.writeFileSync(out, JSON.stringify(report, null, 1));
  console.log('wrote', out);
})();
