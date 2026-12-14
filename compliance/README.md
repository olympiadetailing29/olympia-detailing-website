# Compliance check

Automated checks for the site. Not legal advice. It catches regressions; it doesn't replace a lawyer.

## Run

```
cd compliance
npm install          # axe-core; Playwright + Chromium must already be installed
npm run check        # scans the HTML files in the repo root, then applies the rules
node scan.js https://www.olympiadetailing.com live.json && node rules.js live.json   # live site
```

Exit code 0 means all clear. Each `FAIL` line names the page and the rule.

## What it checks

| Area | How |
|---|---|
| ADA / WCAG 2.1 AA | axe-core on every page (mobile viewport), plus a 40-step keyboard Tab walk checking visible focus |
| Visitor IPs to third parties | Every non-Olympia host requested on page load; Google Fonts, trackers and auto-loading iframes in the source |
| Privacy policy accuracy | Policy still names Netlify, Urable, Google and the STOP opt-out; no analytics/ad trackers in source |
| TCPA SMS consent | Every phone field has consent language; SMS box never pre-checked; STOP and rates disclosures present |
| Pricing / ad claims | Every price on a non-blog page is on the official menu (`MENU` in rules.js); banned absolute claims |
| Reviews | Review count is the same on every page (confirm the number against Google) |
| Legal links | Privacy Policy and Terms linked from every page |
| Broken links | All internal links and same-site assets return 200 |
| Security headers | `_headers` sets HSTS, nosniff, Referrer-Policy, X-Frame-Options; live headers when scanning the live URL |

When the menu changes, update `MENU` in `rules.js` in the same PR.
