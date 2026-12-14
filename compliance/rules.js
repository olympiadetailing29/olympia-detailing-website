// Content/legal rule checks on a scan report from scan.js.
// Usage: node compliance/rules.js <report.json> [siteDir]
// Prints PASS/FAIL lines. Exit code 1 if any FAIL.
const fs = require('fs'), path = require('path');
const r = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const dir = process.argv[3];
const fails = [], notes = [];
const F = (m) => fails.push(m), N = (m) => notes.push(m);

// Official price menu. Add a price here when the menu changes.
const MENU = ['$225','$325','$525','$725','$999','$1,499','$1,999','$300',
  '$580','$980','$1,480',            // paint correction (confirm with owner)
  '$1,000'];                          // System X remedy cap on warranty page
const BLOG_PAGES = /ceramic-coating-vs-wax|road-salt|what-to-expect/; // cost-comparison math allowed
const BANNED = [/never (fades?|wax|needs? (wax|washing))/i, /scratch[- ]proof/i, /permanent(ly)? protect/i,
  /\b(forever|bulletproof)\b/i, /\b100% (guarantee|protection)/i, /#1\b|number one detailer/i,
  /lifetime (paint )?warranty for as long as you own/i, /we don.t leave until/i];

const pages = Object.entries(r.pages);
for (const [p, x] of pages) {
  if (x.error) F(`page error ${p}: ${x.error}`);
  if (x.status && x.status >= 400) F(`HTTP ${x.status} ${p}`);
  for (const v of x.axe || []) F(`a11y ${v.id} (${v.impact}) x${v.n} on ${p}: ${v.help}`);
  if ((x.keyboardIssues || []).length) F(`keyboard focus not visible on ${p}: ${x.keyboardIssues.length} element(s)`);
  for (const b of x.broken || []) F(`broken asset on ${p}: ${b}`);
  for (const h of x.thirdPartyOnLoad || []) F(`third-party request on page load (sends visitor IP) ${p}: ${h}`);
  const t = (x.text || '').replace(/©[\s\S]*$/, '');
  if (!BLOG_PAGES.test(p)) for (const m of new Set(t.match(/\$\s?\d[\d,]*/g) || [])) if (!MENU.includes(m.replace(/\s/g,'')) && +m.replace(/[^0-9]/g,'') < 10000) F(`price not on menu ${p}: ${m}`);
  for (const re of BANNED) { const m = t.match(re); if (m) F(`absolute/unsupported claim ${p}: "${m[0]}"`); }
  const counts = new Set((t.match(/\b(\d{1,4})[ \t]+(?:five-star[ \t]+)?(?:Google[ \t]+)?reviews/gi) || []).map(s => s.match(/\d+/)[0]));
  if (counts.size > 1) F(`review count differs within ${p}: ${[...counts]}`);
  x._reviewCounts = [...counts];
  const links = x.links || [];
  if (!links.some(l => /privacy-policy/.test(l))) F(`no Privacy Policy link on ${p}`);
  if (!links.some(l => /terms/.test(l))) F(`no Terms link on ${p}`);
}
const allCounts = new Set(pages.flatMap(([, x]) => x._reviewCounts));
if (allCounts.size > 1) F(`review count differs across pages: ${[...allCounts].join(', ')}`); else N(`review count on site: ${[...allCounts].join('') || 'none'} (confirm against Google Business Profile)`);
for (const l of r.brokenInternalLinks || []) F(`broken internal link: ${l}`);

// Source checks (only when the site directory is given)
if (dir) {
  for (const f of fs.readdirSync(dir).filter(f => f.endsWith('.html'))) {
    const s = fs.readFileSync(path.join(dir, f), 'utf8');
    if (/fonts\.googleapis|fonts\.gstatic/.test(s)) F(`Google Fonts loaded from Google in ${f}`);
    if (/googletagmanager|google-analytics|gtag\(|fbq\(|connect\.facebook|clarity\.ms|hotjar/.test(s)) F(`tracker found in ${f}: privacy policy says no analytics/ad cookies`);
    if (/^\s*<iframe[^>]*\ssrc="https?:/im.test(s)) F(`third-party iframe loads on page view in ${f}`);
    // TCPA: every phone field must sit next to consent language
    const tels = (s.match(/type="tel"/g) || []).length;
    const consent = (s.match(/id="(contactConsent|popupSmsConsent|smsConsent)"/g) || []).length;
    if (tels > consent) F(`phone field without SMS/call consent language in ${f} (${tels} tel, ${consent} consent)`);
    if (/smsConsent"[^>]*\schecked/.test(s)) F(`SMS consent box pre-checked in ${f}`);
    for (const k of ['STOP', 'rates may apply']) if (/popupSmsConsentText|for="smsConsent"/.test(s) && !s.includes(k)) F(`SMS disclosure missing "${k}" in ${f}`);
  }
  const pp = fs.readFileSync(path.join(dir, 'privacy-policy.html'), 'utf8');
  for (const [k, re] of [['Netlify', /Netlify/], ['Urable', /Urable/], ['Google', /Google/], ['STOP opt-out', /STOP/]]) if (!re.test(pp)) F(`privacy policy no longer mentions ${k}`);
  const hdr = fs.existsSync(path.join(dir, '_headers')) ? fs.readFileSync(path.join(dir, '_headers'), 'utf8') : '';
  for (const h of ['X-Content-Type-Options', 'Referrer-Policy', 'X-Frame-Options', 'Strict-Transport-Security']) if (!hdr.includes(h)) F(`security header not set in _headers: ${h}`);
}
// Live response headers (when scanned against the live URL)
for (const [p, x] of pages) if (x.headers) {
  for (const h of ['strict-transport-security', 'x-content-type-options', 'referrer-policy']) if (!x.headers[h]) F(`live header missing on ${p}: ${h}`);
  break;
}
for (const n of notes) console.log('NOTE', n);
for (const f of fails) console.log('FAIL', f);
console.log(fails.length ? `${fails.length} failure(s)` : `ALL CLEAR: ${pages.length} pages checked`);
process.exit(fails.length ? 1 : 0);
