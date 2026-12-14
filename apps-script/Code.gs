/**
 * OLYMPIA DETAILING — WEBSITE LEAD CAPTURE
 * ----------------------------------------
 * One Google Apps Script web app that every form on olympiadetailing.com posts to.
 * For each lead it:
 *   1. Adds a row to the "Leads" tab of the Google Sheet this script is attached to.
 *   2. Emails the customer a branded confirmation from your Gmail
 *      (10% off code for popup / sign-up page, "we got your request" for the contact form).
 *   3. Emails you a new-lead alert. Hit Reply on the alert to answer the customer.
 * It also saves contact-form photos to a private Google Drive folder.
 *
 * Setup: see apps-script/SETUP.md in the website repo.
 * After ANY change to this file: Deploy > Manage deployments > Edit (pencil) >
 * Version: New version > Deploy. The web app URL stays the same.
 */

var CONFIG = {
  BUSINESS_NAME: 'Olympia Detailing',
  PHONE_DISPLAY: '(610) 608-9501',
  PHONE_TEL: '+16106089501',
  TEXT_DISPLAY: '(888) 340-8663',
  TEXT_SMS: '+18883408663',
  BOOKING_URL: 'https://app.urable.com/virtual-shop/qGYTkPjCQ4STbAWDZAve/9jTMg5ahhacZLhKevkly',
  SITE_URL: 'https://olympiadetailing.com',
  PROMO_CODE: 'MAINLINE10',
  LEADS_TAB: 'Leads',
  PHOTO_FOLDER_NAME: 'Olympia Detailing - Lead Photos',
  TIMEZONE: 'America/New_York',
  // Customer emails reply to this address. Install the script under this account so they also come from it.
  FROM_EMAIL: 'support@olympiadetailing.com',
  // New-lead alerts go here. Leave blank to use the account that owns this script.
  // Several inboxes: 'a@x.com,b@y.com'
  ALERT_EMAILS: 'support@olympiadetailing.com',
  OPEN_TAB: 'Open Leads',
  CLIENTS_TAB: 'Clients',
  DUE_TAB: 'Due This Week',
  IMPORT_TAB: 'Import',
  FEED_TAB: 'Urable Feed', // Zapier adds a row here for each new Urable customer / completed job
  SPREADSHEET_NAME: 'Olympia Detailing - CRM System',
  // This script's own web app URL (Deploy > Manage deployments). Used for "Mark reached out" links.
  WEB_APP_URL: 'https://script.google.com/macros/s/AKfycbygzgZNsZY66COJx5iCo3R4QCd3darsQQnLpM4Rj4WTm49ipHCBLj3zZt3x1Zwn7k0/exec',
  DIGEST_HOUR: 8,  // daily "leads needing attention" email, local time
  // Flood guards. The web app URL is public, so a bot could hammer it.
  // Past these caps, leads are still saved to the Sheet but no emails go out,
  // and photo uploads are refused. Real traffic is far below both.
  MAX_LEADS_PER_HOUR: 20,
  MAX_UPLOADS_PER_HOUR: 40
};

// Column order of the Leads tab. Add new columns at the END only.
// "Lead ID", "Email" and "Phone" are the keys a future Clients tab will match on.
var LEAD_HEADERS = [
  'Received', 'Source', 'Status', 'Name', 'Email', 'Phone', 'Vehicle',
  'What They Need', 'Already Tried', 'Why Now', 'Photos', 'Promo Code',
  'SMS Consent', 'Page', 'Customer Email', 'Lead ID', 'Notes',
  'Contacted On', 'Follow-up Date',
  'Consent Time', 'Consent Page', 'Consent Wording'
];
var STATUS_OPTIONS = ['New', 'Contacted', 'Quoted', 'Booked', 'Lost'];
var IMPORT_SOURCE = 'Urable import'; // leads brought in from Urable: never flagged red, surfaced by Follow-up Date

var SOURCES = {
  popup:   { label: 'Popup (10% off)',     offer: true  },
  signup:  { label: 'Sign-up page (10% off)', offer: true },
  contact: { label: 'Contact form',        offer: false }
};

/* ───────────────────────── WEB APP ENTRY POINTS ───────────────────────── */

function doGet(e) {
  var p = (e && e.parameter) || {};
  if (p.a === 'reached' && p.id && p.t && p.t === crmToken_()) {
    var ok = markReachedOut_(p.id);
    return HtmlService.createHtmlOutput(
      '<meta name="viewport" content="width=device-width,initial-scale=1">' +
      '<div style="font-family:Helvetica,Arial,sans-serif;padding:40px 24px;text-align:center;color:#1A0A0A;">' +
      '<div style="font-size:22px;font-weight:bold;margin-bottom:8px;">' + (ok ? 'Marked as reached out' : 'Client not found') + '</div>' +
      '<div style="color:#5C5050;font-size:15px;">' + (ok ? 'They will drop off the list for 7 days.' : 'Check the Clients tab.') + '</div></div>')
      .setTitle('Olympia CRM');
  }
  return json_({ ok: true, service: 'Olympia Detailing lead capture' });
}

function doPost(e) {
  var data;
  try {
    data = JSON.parse((e && e.postData && e.postData.contents) || '{}');
  } catch (err) {
    return json_({ ok: false, error: 'Bad request' });
  }
  try {
    if (data.action === 'upload') return json_(handleUpload_(data));
    return json_(handleLead_(data));
  } catch (err) {
    console.error(err);
    return json_({ ok: false, error: 'Server error' });
  }
}

/* ───────────────────────── LEADS ───────────────────────── */

function handleLead_(d) {
  // Spam guards. Bots get a fake "ok" so they don't retry.
  if (clean_(d.website)) return { ok: true };                 // honeypot filled
  if (Number(d.elapsed) > 0 && Number(d.elapsed) < 2500) return { ok: true }; // submitted too fast

  var source = SOURCES[d.source] ? d.source : 'contact';
  var lead = {
    source: source,
    // Names: letters, spaces, apostrophes and hyphens only. Blocks links and code in the name,
    // which is echoed back in the customer's confirmation email.
    name: cleanName_(d.name),
    email: clean_(d.email, 254).toLowerCase(),
    phone: formatPhone_(clean_(d.phone, 25)),
    vehicle: clean_(d.vehicle, 200),
    message: clean_(d.message, 4000),
    tried: clean_(d.tried, 2000),
    why: clean_(d.why, 2000),
    // Only links to photos this script saved in your Drive. Anything else is dropped,
    // so nobody can slip a fake link into your new-lead alert.
    photos: cleanPhotoLinks_(d.photos),
    smsConsent: d.smsConsent === true ? 'Yes' : (d.smsConsent === false ? 'No' : ''),
    page: clean_(d.page, 100),
    pageUrl: clean_(d.pageUrl, 300),
    // Consent record: the exact wording the visitor saw, the page, and when.
    // This is the proof of consent if anyone later says they never agreed to texts.
    consentText: clean_(d.consentText, 2000),
    consentAt: Utilities.formatDate(new Date(), CONFIG.TIMEZONE, "yyyy-MM-dd HH:mm:ss z") +
      (clean_(d.consentAt, 40) ? ' (browser: ' + clean_(d.consentAt, 40) + ')' : '')
  };
  // Only a checked box counts as text consent. Popup and sign-up leads without it are email/call only.
  lead.canText = lead.smsConsent === 'Yes' || source === 'contact';

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(lead.email)) return { ok: false, error: 'Please enter a valid email address.' };
  var phoneDigits = lead.phone.replace(/\D/g, '').length;
  if (phoneDigits < 10 || phoneDigits > 15) return { ok: false, error: 'Please enter a valid phone number.' };
  if (source === 'contact' && (!lead.name || !lead.message)) return { ok: false, error: 'Please fill in the required fields.' };

  // Same person, same form, within 10 minutes = double tap. Don't log or email twice.
  var cache = CacheService.getScriptCache();
  var dupKey = 'lead:' + source + ':' + lead.email;
  if (cache.get(dupKey)) return { ok: true, duplicate: true };

  lead.id = 'L' + Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'yyMMdd-HHmmss') + '-' + Math.floor(Math.random() * 900 + 100);
  lead.promo = SOURCES[source].offer ? CONFIG.PROMO_CODE : '';

  // Flood guard: past the hourly cap, save the row but send no emails.
  // Stops a bot from using your Gmail to blast confirmation emails at strangers.
  if (overLimit_('lead', CONFIG.MAX_LEADS_PER_HOUR)) {
    appendLead_(lead);
    cache.put(dupKey, '1', 600);
    setLeadCell_(lead.id, 'Customer Email', 'Held: hourly limit hit (possible spam)');
    sendFloodWarning_();
    return { ok: true };
  }

  appendLead_(lead);
  cache.put(dupKey, '1', 600);

  // Customer confirmation
  var status = 'Sent';
  try {
    sendCustomerEmail_(lead);
  } catch (err) {
    console.error('Customer email failed', err);
    status = 'Failed: ' + String(err.message || err).slice(0, 120);
  }
  setLeadCell_(lead.id, 'Customer Email', status);

  // Owner alert
  try {
    sendOwnerAlert_(lead, status);
  } catch (err) {
    console.error('Owner alert failed', err);
  }

  return { ok: true };
}

function appendLead_(lead) {
  var values = {
    'Received': new Date(),
    'Source': SOURCES[lead.source].label,
    'Status': 'New',
    'Name': lead.name,
    'Email': lead.email,
    'Phone': lead.phone,
    'Vehicle': lead.vehicle,
    'What They Need': lead.message,
    'Already Tried': lead.tried,
    'Why Now': lead.why,
    'Photos': lead.photos,
    'Promo Code': lead.promo,
    'SMS Consent': lead.smsConsent,
    'Page': lead.page,
    'Customer Email': 'Sending...',
    'Lead ID': lead.id,
    'Notes': '',
    'Contacted On': '',
    'Follow-up Date': '',
    'Consent Time': lead.consentText ? lead.consentAt : '',
    'Consent Page': lead.consentText ? (lead.pageUrl || lead.page) : '',
    'Consent Wording': lead.consentText
  };
  var rowValues = LEAD_HEADERS.map(function (h) { return safeCell_(values[h]); });

  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var sheet = getLeadsSheet_();
    sheet.appendRow(rowValues);
    sortNewestFirst_(sheet);
  } finally {
    lock.releaseLock();
  }
}

/* ───────────────────────── PHOTO UPLOADS ───────────────────────── */

function handleUpload_(d) {
  if (overLimit_('upload', CONFIG.MAX_UPLOADS_PER_HOUR)) {
    return { ok: false, error: 'Too many uploads right now. Text your photos to ' + CONFIG.TEXT_DISPLAY + '.' };
  }
  var type = clean_(d.type, 50).toLowerCase() || 'image/jpeg';
  if (ALLOWED_PHOTO_TYPES.indexOf(type) < 0) return { ok: false, error: 'Photos only (JPG, PNG, WebP or HEIC).' };
  if (typeof d.data !== 'string' || !d.data || d.data.length > 14000000) return { ok: false, error: 'Photo is too large' };
  if (!/^[A-Za-z0-9+\/]+=*$/.test(d.data)) return { ok: false, error: 'Images only' };

  var bytes = Utilities.base64Decode(d.data);
  // Check the file really is a photo, not something renamed to look like one.
  if (!looksLikeImage_(bytes)) return { ok: false, error: 'Photos only (JPG, PNG, WebP or HEIC).' };
  var stamp = Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'yyyy-MM-dd HHmmss');
  var name = stamp + ' ' + (clean_(d.name, 80).replace(/[^\w.\- ]/g, '') || 'photo.jpg');
  var file = getPhotoFolder_().createFile(Utilities.newBlob(bytes, type, name));
  // Private by default: only you (the Drive owner) can open these links.
  return { ok: true, url: file.getUrl() };
}

/* ───────────────────────── EMAILS ───────────────────────── */

function sendCustomerEmail_(lead) {
  var first = firstName_(lead.name);
  var subject, html, text;

  if (SOURCES[lead.source].offer) {
    subject = 'Your 10% off code: ' + CONFIG.PROMO_CODE;
    html = offerEmailHtml_(first);
    text = (first ? first + ', your' : 'Your') + ' 10% off code is ' + CONFIG.PROMO_CODE + '.\n\n' +
      'Use it on your first detail or ceramic coating. Enter it when you book online or mention it when you call.\n\n' +
      'Book online: ' + CONFIG.BOOKING_URL + '\n' +
      'Call: ' + CONFIG.PHONE_DISPLAY + '\n\n' +
      'First-time customers only. One-time use. Cannot be combined with other offers.\n\n' +
      'The Olympia Detailing Team\n' + CONFIG.PHONE_DISPLAY + ' · olympiadetailing.com';
  } else {
    subject = first ? 'We got your request, ' + first : 'We got your request';
    html = contactEmailHtml_(first, lead);
    text = (first ? first + ', we' : 'We') + ' got your request.\n\n' +
      'Our team is reviewing your details now. Expect a call or text within a few hours.\n\n' +
      'Want to lock in a time now? Book online: ' + CONFIG.BOOKING_URL + '\n' +
      'Need us sooner? Call ' + CONFIG.PHONE_DISPLAY + ' or text ' + CONFIG.TEXT_DISPLAY + '.\n\n' +
      'The Olympia Detailing Team\n' + CONFIG.PHONE_DISPLAY + ' · olympiadetailing.com';
  }

  sendAsBusiness_(lead.email, subject, text, html);
}

// The script runs under the FROM_EMAIL account (support@), so mail goes out from it directly.
// If you ever run it under another account, replies still go to FROM_EMAIL.
function sendAsBusiness_(to, subject, text, html) {
  MailApp.sendEmail({
    to: to, subject: subject, body: text, htmlBody: html, name: CONFIG.BUSINESS_NAME, replyTo: CONFIG.FROM_EMAIL,
    inlineImages: { odlogo: Utilities.newBlob(Utilities.base64Decode(LOGO_JPG_BASE64), 'image/jpeg', 'olympia-logo.jpg') }
  });
}

function sendOwnerAlert_(lead, customerEmailStatus) {
  var to = CONFIG.ALERT_EMAILS || Session.getEffectiveUser().getEmail();
  var rows = [
    ['Source', SOURCES[lead.source].label],
    ['Name', lead.name],
    ['Phone', lead.phone],
    ['Email', lead.email],
    ['Vehicle', lead.vehicle],
    ['What they need', lead.message],
    ['Already tried', lead.tried],
    ['Why now', lead.why],
    ['Photos', lead.photos],
    ['Promo code', lead.promo],
    ['SMS consent', lead.smsConsent],
    ['Texting', lead.source === 'contact' ? 'OK to text about this request only. No marketing texts.'
      : (lead.smsConsent === 'Yes' ? 'Consented. OK to text the code and offers.' : 'NO text consent. Email or call only. Do not text.')],
    ['Page', lead.page + (lead.pageUrl ? ' (' + lead.pageUrl + ')' : '')],
    ['Confirmation email', customerEmailStatus]
  ].filter(function (r) { return r[1]; });

  var digits = lead.phone.replace(/\D/g, '');
  var sheetUrl = SpreadsheetApp.getActiveSpreadsheet().getUrl();
  var html =
    '<div style="font-family:Arial,sans-serif;max-width:560px;">' +
    '<div style="background:#7D1E2A;color:#F5F2F0;padding:14px 18px;font-weight:bold;letter-spacing:0.08em;text-transform:uppercase;font-size:13px;">New lead · ' + esc_(SOURCES[lead.source].label) + '</div>' +
    '<div style="padding:14px 18px;background:#F5F2F0;">' +
    '<a href="tel:' + digits + '" style="display:inline-block;background:#1A0A0A;color:#F5F2F0;padding:10px 16px;text-decoration:none;font-weight:bold;margin:0 6px 6px 0;">Call</a>' +
    (lead.canText ? '<a href="sms:' + digits + '" style="display:inline-block;background:#1A0A0A;color:#F5F2F0;padding:10px 16px;text-decoration:none;font-weight:bold;margin:0 6px 6px 0;">Text</a>' : '') +
    '<a href="' + sheetUrl + '" style="display:inline-block;border:1px solid #C8C0BC;color:#1A0A0A;padding:9px 16px;text-decoration:none;font-weight:bold;margin:0 6px 6px 0;">Open Sheet</a>' +
    '<table cellpadding="6" cellspacing="0" style="border-collapse:collapse;width:100%;margin-top:8px;font-size:14px;">' +
    rows.map(function (r) {
      var val = r[0] === 'Photos' ? linkify_(r[1]) : esc_(r[1]).replace(/\n/g, '<br>');
      return '<tr><td style="color:#888080;vertical-align:top;white-space:nowrap;border-top:1px solid #D6D0CE;">' + esc_(r[0]) +
        '</td><td style="color:#1A0A0A;border-top:1px solid #D6D0CE;">' + val + '</td></tr>';
    }).join('') +
    '</table><p style="color:#888080;font-size:12px;">Reply to this email to answer ' + esc_(lead.name || 'the lead') + ' directly.</p></div></div>';

  MailApp.sendEmail({
    to: to,
    replyTo: lead.email,
    subject: 'New lead: ' + (lead.name || lead.email) + ' · ' + SOURCES[lead.source].label,
    body: rows.map(function (r) { return r[0] + ': ' + r[1]; }).join('\n') + '\n\nSheet: ' + sheetUrl,
    htmlBody: html,
    name: 'Olympia Website'
  });
}

/* ───────────────────────── EMAIL TEMPLATES (brand system) ───────────────────────── */

var F_HEAD = "font-family:Helvetica,Arial,sans-serif;";
var F_BODY = "font-family:Helvetica,Arial,sans-serif;";

function shell_(preheader, inner) {
  return '<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '</head>' +
    '<body style="margin:0;padding:0;background:#EDEAE8;">' +
    '<div style="display:none;max-height:0;overflow:hidden;">' + esc_(preheader) + '</div>' +
    '<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="background:#EDEAE8;"><tr><td align="center" style="padding:16px 8px;">' +
    '<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="max-width:600px;background:#EDEAE8;">' +
    headerRow_() + inner + signatureRow_() + footerRow_() +
    '</table></td></tr></table></body></html>';
}

function headerRow_() {
  return '<tr><td style="background:#1A0A0A;border-bottom:1px solid #2A1A1A;padding:18px 24px;">' +
    '<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%"><tr>' +
    '<td><img src="cid:odlogo" alt="Olympia Detailing" width="64" height="64" style="display:block;width:64px;height:64px;border-radius:4px;"></td>' +
    '<td align="right" valign="middle" style="' + F_HEAD + 'font-size:11px;font-weight:700;letter-spacing:1px;color:#888080;text-transform:uppercase;">Wayne, PA · Main Line</td>' +
    '</tr></table></td></tr>';
}

function heroRow_(eyebrow, headlineHtml, subhead) {
  return '<tr><td style="background:#1A0A0A;padding:36px 24px 32px;">' +
    '<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin-bottom:16px;"><tr>' +
    '<td style="width:28px;vertical-align:middle;"><div style="height:2px;line-height:2px;font-size:0;background:#7D1E2A;">&nbsp;</div></td>' +
    '<td style="padding-left:10px;' + F_HEAD + 'font-size:11px;font-weight:700;letter-spacing:1.5px;color:#888080;text-transform:uppercase;">' + esc_(eyebrow) + '</td>' +
    '</tr></table>' +
    '<div style="' + F_HEAD + 'font-size:32px;font-weight:700;line-height:1.15;letter-spacing:0.5px;text-transform:uppercase;color:#F5F2F0;">' + headlineHtml + '</div>' +
    '<p style="' + F_BODY + 'font-size:16px;color:#B0A8A4;line-height:1.6;margin:18px 0 0;">' + esc_(subhead) + '</p>' +
    '</td></tr>';
}

function ctaButtons_() {
  return '<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 12px;"><tr>' +
    '<td style="background:#7D1E2A;"><a href="' + CONFIG.BOOKING_URL + '" style="display:inline-block;padding:16px 32px;' + F_HEAD + 'font-size:14px;font-weight:700;letter-spacing:1px;text-transform:uppercase;color:#F5F2F0;text-decoration:none;">Book Your Detail →</a></td>' +
    '</tr></table>' +
    '<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 8px;"><tr>' +
    '<td style="border:1px solid #C8C0BC;"><a href="tel:' + CONFIG.PHONE_TEL + '" style="display:inline-block;padding:15px 32px;' + F_HEAD + 'font-size:14px;font-weight:700;letter-spacing:1px;text-transform:uppercase;color:#1A0A0A;text-decoration:none;">Call ' + CONFIG.PHONE_DISPLAY + '</a></td>' +
    '</tr></table>';
}

function offerEmailHtml_(first) {
  var inner =
    heroRow_('Welcome to Olympia Detailing',
      'Your 10% off<br><span style="color:#7D1E2A;">is locked in.</span>',
      (first ? first + ', your' : 'Your') + ' code is ready. Use it on your first detail or ceramic coating.') +
    '<tr><td style="background:#7D1E2A;padding:22px 24px;" align="center">' +
    '<div style="' + F_HEAD + 'font-size:12px;font-weight:700;letter-spacing:1.5px;text-transform:uppercase;color:#F0C4C8;margin-bottom:10px;">Your code · 10% off</div>' +
    '<div style="display:inline-block;background:#F5F2F0;padding:10px 26px;' + F_HEAD + 'font-size:26px;font-weight:700;letter-spacing:3px;color:#7D1E2A;">' + CONFIG.PROMO_CODE + '</div>' +
    '</td></tr>' +
    '<tr><td style="background:#F5F2F0;padding:30px 24px 24px;">' +
    '<p style="' + F_BODY + 'font-size:16px;color:#1A0A0A;line-height:1.65;margin:0 0 24px;">We come to your driveway or office anywhere on the Main Line. Enter <strong>' + CONFIG.PROMO_CODE + '</strong> when you book online, or mention it when you call.</p>' +
    ctaButtons_() +
    '<p style="' + F_BODY + 'font-size:12px;color:#888080;line-height:1.5;margin:16px 0 0;">First-time customers only. One-time use. Cannot be combined with other offers.</p>' +
    '</td></tr>';
  return shell_('Your 10% off code: ' + CONFIG.PROMO_CODE, inner);
}

function contactEmailHtml_(first, lead) {
  var recap = '';
  if (lead.vehicle || lead.message) {
    recap = '<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin:0 0 24px;"><tr>' +
      '<td style="background:#EDEAE8;border-top:3px solid #7D1E2A;padding:14px 16px;">' +
      '<div style="' + F_HEAD + 'font-size:11px;font-weight:700;letter-spacing:1px;text-transform:uppercase;color:#888080;margin-bottom:6px;">Your request</div>' +
      (lead.vehicle ? '<div style="' + F_BODY + 'font-size:15px;font-weight:500;color:#1A0A0A;margin-bottom:6px;">' + esc_(lead.vehicle) + '</div>' : '') +
      (lead.message ? '<div style="' + F_BODY + 'font-size:14px;color:#5C5050;line-height:1.6;">' + esc_(truncate_(lead.message, 280)).replace(/\n/g, '<br>') + '</div>' : '') +
      '</td></tr></table>';
  }
  var inner =
    heroRow_('Request received',
      'Your vehicle is<br><span style="color:#7D1E2A;">in good hands.</span>',
      (first ? first + ', our' : 'Our') + ' team is reviewing your details now. Expect a call or text within a few hours.') +
    '<tr><td style="background:#F5F2F0;padding:30px 24px 24px;">' +
    recap +
    '<p style="' + F_BODY + 'font-size:16px;color:#1A0A0A;line-height:1.65;margin:0 0 20px;">Want to lock in a time now? Book online and pick the slot that fits your schedule. We come to you.</p>' +
    ctaButtons_() +
    '<p style="' + F_BODY + 'font-size:13px;color:#5C5050;line-height:1.5;margin:16px 0 0;">Prefer to text? <a href="sms:' + CONFIG.TEXT_SMS + '" style="color:#7D1E2A;font-weight:700;text-decoration:none;">' + CONFIG.TEXT_DISPLAY + '</a></p>' +
    '</td></tr>';
  return shell_('We got your request. Expect a call or text within a few hours.', inner);
}

function signatureRow_() {
  return '<tr><td style="background:#EDEAE8;border-top:1px solid #D6D0CE;padding:24px;">' +
    '<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%"><tr><td>' +
    '<div style="' + F_HEAD + 'font-size:16px;font-weight:700;text-transform:uppercase;color:#1A0A0A;letter-spacing:0.5px;">The Olympia Detailing Team</div>' +
    '<div style="' + F_BODY + 'font-size:12px;color:#888080;margin-top:2px;">' + CONFIG.PHONE_DISPLAY + ' · <a href="' + CONFIG.SITE_URL + '" style="color:#888080;text-decoration:none;">olympiadetailing.com</a></div>' +
    '<div style="' + F_BODY + 'font-size:12px;color:#888080;margin-top:1px;">Wayne, PA · Serving the Main Line &amp; Greater Philadelphia</div>' +
    '</td><td align="right" valign="middle" width="52">' +
    '<img src="cid:odlogo" alt="" width="44" height="44" style="display:block;width:44px;height:44px;border-radius:3px;">' +
    '</td></tr></table></td></tr>';
}

function footerRow_() {
  return '<tr><td style="background:#1A0A0A;padding:18px 24px;">' +
    '<p style="' + F_BODY + 'font-size:11px;color:#888080;margin:0;line-height:1.6;">You\'re receiving this because you contacted Olympia Detailing at olympiadetailing.com. Reply to this email to reach our team.</p>' +
    '<p style="' + F_HEAD + 'font-size:11px;font-weight:700;letter-spacing:1px;text-transform:uppercase;color:#5C5050;margin:8px 0 0;">Mobile · Main Line · Philly</p>' +
    '</td></tr>';
}

/* ───────────────────────── SETUP & TESTS (run from the editor) ───────────────────────── */

/** Run once after pasting the code. Builds the Leads tab and the photo folder, and asks for permissions. */
function setup() {
  var sheet = getLeadsSheet_();
  sheet.getRange(1, 1, 1, LEAD_HEADERS.length).setValues([LEAD_HEADERS])
    .setFontWeight('bold').setBackground('#1A0A0A').setFontColor('#F5F2F0');
  sheet.setFrozenRows(1);
  sheet.getRange('A2:A').setNumberFormat('mmm d, yyyy h:mm am/pm');
  var statusCol = LEAD_HEADERS.indexOf('Status') + 1;
  sheet.getRange(2, statusCol, sheet.getMaxRows() - 1, 1).setDataValidation(
    SpreadsheetApp.newDataValidation().requireValueInList(STATUS_OPTIONS, true).build());
  var widths = { 'Received': 150, 'Source': 150, 'Status': 95, 'Name': 150, 'Email': 210, 'Phone': 120, 'Vehicle': 170, 'What They Need': 300, 'Already Tried': 200, 'Why Now': 200, 'Photos': 200 };
  LEAD_HEADERS.forEach(function (h, i) { if (widths[h]) sheet.setColumnWidth(i + 1, widths[h]); });

  // Drop the empty default tab if it's still there.
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var blank = ss.getSheetByName('Sheet1');
  if (blank && ss.getSheets().length > 1 && blank.getLastRow() === 0) ss.deleteSheet(blank);

  getPhotoFolder_();
  setupTracker();
  setupClients_();
  console.log('Setup complete. Alerts go to: ' + (CONFIG.ALERT_EMAILS || Session.getEffectiveUser().getEmail()));
}

/** Sends both test emails to YOU and logs two test rows. Delete the rows after. */
function sendTestLeads() {
  var me = Session.getEffectiveUser().getEmail();
  CacheService.getScriptCache().removeAll(['lead:popup:' + me, 'lead:contact:' + me]);
  console.log(JSON.stringify(handleLead_({ source: 'popup', name: 'Test Popup', email: me, phone: '6105550100', page: 'TEST', smsConsent: false, consentText: 'TEST: SMS NOT CHECKED' })));
  CacheService.getScriptCache().remove('lead:contact:' + me);
  console.log(JSON.stringify(handleLead_({
    source: 'contact', name: 'Test Contact', email: me, phone: '6105550100',
    vehicle: '2023 Porsche Cayenne GTS', message: 'Swirl marks on the hood. Want ceramic before winter.', page: 'TEST'
  })));
}


/* ───────────────────────── LEAD TRACKER ─────────────────────────
 * The Leads tab is where every lead lives until it's worked:
 *   - Newest leads sit at the top.
 *   - Change Status from New and "Contacted On" fills in by itself.
 *   - Set a Follow-up Date to get reminded.
 *   - Colors: red = New and untouched 24h+, orange = follow-up due,
 *     yellow = New, blue = Contacted/Quoted, green = Booked, grey = Lost.
 * The Open Leads tab lists everything not Booked or Lost.
 * A daily email at 8 AM lists New leads and due follow-ups (nothing sent if all clear).
 */

/** Run once (setup() also runs it). Safe to run again. */
function setupTracker() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = getLeadsSheet_();
  var cols = LEAD_HEADERS.length;
  var maxRows = sheet.getMaxRows();
  if (sheet.getMaxColumns() < cols) sheet.insertColumnsAfter(sheet.getMaxColumns(), cols - sheet.getMaxColumns());

  sheet.getRange(1, 1, 1, cols).setValues([LEAD_HEADERS])
    .setFontWeight('bold').setBackground('#1A0A0A').setFontColor('#F5F2F0');
  sheet.setFrozenRows(1);
  sheet.setFrozenColumns(0);

  var c = function (h) { return LEAD_HEADERS.indexOf(h) + 1; };
  var L = function (h) { return colLetter_(c(h)); };
  sheet.getRange(2, c('Received'), maxRows - 1, 1).setNumberFormat('mmm d, yyyy h:mm am/pm');
  sheet.getRange(2, c('Status'), maxRows - 1, 1).setDataValidation(
    SpreadsheetApp.newDataValidation().requireValueInList(STATUS_OPTIONS, true).setAllowInvalid(false).build());
  sheet.getRange(2, c('Contacted On'), maxRows - 1, 1).setNumberFormat('mmm d, yyyy');
  sheet.getRange(2, c('Follow-up Date'), maxRows - 1, 1).setNumberFormat('mmm d, yyyy').setDataValidation(
    SpreadsheetApp.newDataValidation().requireDate().setAllowInvalid(false)
      .setHelpText('Pick a date to be reminded about this lead.').build());
  sheet.setColumnWidth(c('Status'), 105);
  sheet.setColumnWidth(c('Notes'), 260);
  sheet.setColumnWidth(c('Contacted On'), 120);
  sheet.setColumnWidth(c('Follow-up Date'), 120);

  // Row colors. First matching rule wins.
  var all = sheet.getRange(2, 1, maxRows - 1, cols);
  var S = '$' + L('Status') + '2', R = '$' + L('Received') + '2', F = '$' + L('Follow-up Date') + '2';
  var rule = function (formula, bg, font) {
    var b = SpreadsheetApp.newConditionalFormatRule().whenFormulaSatisfied(formula).setBackground(bg).setRanges([all]);
    if (font) b.setFontColor(font);
    return b.build();
  };
  sheet.setConditionalFormatRules([
    rule('=AND(' + S + '="New",' + R + '<>"",NOW()-' + R + '>1,$' + L('Source') + '2<>"' + IMPORT_SOURCE + '")', '#F4C7C3'),
    rule('=AND(' + F + '<>"",' + F + '<=TODAY(),' + S + '<>"Booked",' + S + '<>"Lost")', '#FCE8B2'),
    rule('=' + S + '="New"', '#FFF6D5'),
    rule('=OR(' + S + '="Contacted",' + S + '="Quoted")', '#DCE8FB'),
    rule('=' + S + '="Booked"', '#D9EAD3'),
    rule('=' + S + '="Lost"', '#EEEEEE', '#888080')
  ]);
  sortNewestFirst_(sheet);

  // Open Leads tab: live list of everything not Booked or Lost, newest first. Read-only view.
  var open = ss.getSheetByName(CONFIG.OPEN_TAB) || ss.insertSheet(CONFIG.OPEN_TAB, 1);
  open.clear();
  open.clearConditionalFormatRules();
  var pick = ['Status', 'Received', 'Name', 'Phone', 'Email', 'Source', 'Vehicle', 'What They Need', 'Follow-up Date', 'Notes'];
  var q = "select " + pick.map(L).join(', ') +
    " where " + L('Received') + " is not null and " + L('Status') + " <> 'Booked' and " + L('Status') + " <> 'Lost'" +
    " order by " + L('Received') + " desc";
  open.getRange('A1').setFormula('=IFERROR(QUERY(' + quoteTab_(CONFIG.LEADS_TAB) + '!A1:' + L(LEAD_HEADERS[cols - 1]) + ',"' + q + '",1),"No open leads")');
  open.getRange('A1').setNote('This tab updates by itself. To change a lead, edit its Status, Follow-up Date or Notes on the Leads tab.');
  open.getRange(1, 1, 1, pick.length).setFontWeight('bold').setBackground('#7D1E2A').setFontColor('#F5F2F0');
  open.setFrozenRows(1);
  open.getRange('B2:B').setNumberFormat('mmm d, h:mm am/pm');
  open.getRange('I2:I').setNumberFormat('mmm d, yyyy');
  [95, 130, 150, 120, 210, 140, 170, 300, 110, 260].forEach(function (w, i) { open.setColumnWidth(i + 1, w); });
  var openAll = open.getRange('A2:J');
  open.setConditionalFormatRules([
    SpreadsheetApp.newConditionalFormatRule().whenFormulaSatisfied('=AND($A2="New",$B2<>"",NOW()-$B2>1,$F2<>"' + IMPORT_SOURCE + '")').setBackground('#F4C7C3').setRanges([openAll]).build(),
    SpreadsheetApp.newConditionalFormatRule().whenFormulaSatisfied('=AND($I2<>"",$I2<=TODAY())').setBackground('#FCE8B2').setRanges([openAll]).build()
  ]);
  var prot = open.protect().setDescription('Auto-filled from Leads');
  prot.setWarningOnly(true);

  installDigestTrigger_();
  console.log('Tracker ready.');
}

/** Run once to build the client retention side. Safe to run again. */
function setupCRM() {
  setupTracker();
  setupClients_();
  setupFeed_();
  setupReviews_();
  setupSocial_();
  SpreadsheetApp.getActiveSpreadsheet().rename(CONFIG.SPREADSHEET_NAME);
  console.log('CRM ready.');
}

/** Simple trigger: stamps "Contacted On" the first time a lead's Status moves off New. */
function onEdit(e) {
  try {
    var sheet = e.range.getSheet();
    if (e.range.getRow() < 2) return;
    if (sheet.getName() === CONFIG.CLIENTS_TAB) return onClientEdit_(e);
    if (sheet.getName() !== CONFIG.LEADS_TAB) return;
    var statusCol = LEAD_HEADERS.indexOf('Status') + 1;
    var contactedCol = LEAD_HEADERS.indexOf('Contacted On') + 1;
    if (e.range.getColumn() > statusCol || e.range.getLastColumn() < statusCol) return;
    for (var r = e.range.getRow(); r <= e.range.getLastRow(); r++) {
      var status = sheet.getRange(r, statusCol).getValue();
      var stamp = sheet.getRange(r, contactedCol);
      if (status && status !== 'New' && status !== 'Lost' && !stamp.getValue()) stamp.setValue(new Date());
      if (status === 'Booked') leadToClient_(sheet, r);
    }
  } catch (err) {
    console.error('onEdit', err);
  }
}

/**
 * Daily 8 AM email, built to be worked top to bottom on a phone:
 *   1. OVERDUE CLIENTS: every one, most overdue first, with due date and days overdue.
 *   2. DUE IN THE NEXT 7 DAYS: soonest first, with due date.
 *   3. New leads not contacted, then lead follow-ups due today or earlier.
 *   4. Worth a check-in: seasonal / reactivate (capped).
 *   Footer: how many clients still need a cadence, so they start showing up.
 * Each client has one-tap Text (pre-written message), Call, Email and "Mark reached out" links.
 * Sends nothing when all clear.
 */
function dailyDigest() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var url = ss.getUrl();
  var F = 'font-family:Helvetica,Arial,sans-serif;';
  var fmt = function (d) { return d instanceof Date ? Utilities.formatDate(d, CONFIG.TIMEZONE, 'MMM d') : ''; };
  var fmtDay = function (d) { return d instanceof Date ? Utilities.formatDate(d, CONFIG.TIMEZONE, 'EEE MMM d') : ''; };
  var section = function (title, count, color) {
    return '<tr><td style="padding:22px 0 4px;' + F + 'font-size:12px;letter-spacing:1px;color:' + (color || '#7D1E2A') +
      ';font-weight:bold;border-bottom:2px solid ' + (color || '#7D1E2A') + ';">' + title + ' (' + count + ')</td></tr>';
  };
  var btn = function (href, label) {
    return '<a href="' + href + '" style="display:inline-block;border:1px solid #C8C0BC;color:#1A0A0A;padding:6px 12px;margin:6px 6px 0 0;text-decoration:none;font-size:13px;font-weight:bold;">' + label + '</a>';
  };
  var note = function (s) {
    return '<tr><td style="padding:10px 0;' + F + 'font-size:13px;color:#5C5050;">' + s + '</td></tr>';
  };
  var tel10 = function (p) { return String(p || '').replace(/\D/g, '').slice(-10); };
  var plural = function (n, word) { return n + ' ' + word + (n === 1 ? '' : 's'); };
  var today = new Date(); today.setHours(0, 0, 0, 0);
  var daysFrom = function (d) { return Math.round((d - today) / 864e5); }; // negative = in the past

  // Leads
  var fresh = [], due = [];
  var leads = getLeadsSheet_(), ll = leads.getLastRow();
  var li = function (h) { return LEAD_HEADERS.indexOf(h); };
  var endToday = new Date(); endToday.setHours(23, 59, 59, 999);
  if (ll >= 2) leads.getRange(2, 1, ll - 1, LEAD_HEADERS.length).getValues().forEach(function (r) {
    if (!r[li('Received')]) return;
    var st = r[li('Status')], fu = r[li('Follow-up Date')];
    if (st === 'Booked' || st === 'Lost') return;
    // Imported (old) leads only show up on their follow-up date, not as fresh "new" leads.
    if (st === 'New' && r[li('Source')] !== IMPORT_SOURCE) fresh.push(r);
    else if (fu instanceof Date && fu <= endToday) due.push(r);
  });
  var leadLine = function (r, why) {
    var t = tel10(r[li('Phone')]);
    return '<tr><td style="padding:10px 0;border-bottom:1px solid #D6D0CE;' + F + 'font-size:14px;color:#1A0A0A;line-height:1.5;">' +
      '<b>' + esc_(r[li('Name')] || '(no name)') + '</b> &middot; ' + esc_(r[li('Source')]) + '<br>' +
      '<span style="color:#5C5050;">' + why + '</span><br>' +
      (t ? btn('tel:+1' + t, 'Call') + btn('sms:+1' + t, 'Text') : '') +
      (r[li('Email')] ? btn('mailto:' + esc_(r[li('Email')]), 'Email') : '') + '</td></tr>';
  };

  // Clients, bucketed by the Flag column (a live formula on the Clients tab).
  var cs = getClientsSheet_(), cl = cs.getLastRow();
  var ci = function (h) { return CLIENT_HEADERS.indexOf(h); };
  var overdue = [], upcoming = [], checkin = [], counts = { 'Needs cadence': 0, 'Needs last service': 0, 'Reached out': 0 };
  if (cl >= 2) cs.getRange(2, 1, cl - 1, CLIENT_HEADERS.length).getValues().forEach(function (r, i) {
    var flag = r[ci('Flag')];
    if (!r[ci('Name')]) return;
    if (counts.hasOwnProperty(flag)) { counts[flag]++; return; }
    var c = { flag: flag, name: r[ci('Name')], phone: r[ci('Phone')], email: r[ci('Email')],
      vehicle: r[ci('Vehicle')], cadence: r[ci('Cadence')], last: r[ci('Last Service')], pkg: r[ci('Last Package')],
      next: r[ci('Next Due')], id: r[ci('Client ID')], row: i + 2 };
    if (flag === 'Overdue') overdue.push(c);
    else if (flag === 'Due this week') upcoming.push(c);
    else if (flag === 'Seasonal' || flag === 'Reactivate') checkin.push(c);
  });
  var byNext = function (a, b) { return (a.next || 0) - (b.next || 0); };
  overdue.sort(byNext);   // oldest due date = most overdue, first
  upcoming.sort(byNext);  // soonest first
  checkin.sort(function (a, b) { return (a.last || 0) - (b.last || 0); });

  var total = overdue.length + upcoming.length + checkin.length + fresh.length + due.length;
  if (!total) return;

  // "Mark reached out" opens the client's Last Reached Out cell in the Sheet (tap it, pick today).
  // A web-app link would be one tap, but Google breaks those when a phone or browser is signed in to 2+ Google accounts.
  var rowLink = function (c) {
    return url.replace(/\/edit.*$/, '') + '/edit#gid=' + cs.getSheetId() + '&range=' + colLetter_(ci('Last Reached Out') + 1) + c.row;
  };
  var clientLine = function (c, when) {
    var t = tel10(c.phone), msg = clientMessage_(c, c.flag);
    var detail = [c.cadence, c.pkg ? 'last: ' + esc_(c.pkg) + (c.last ? ' (' + fmt(c.last) + ')' : '') : (c.last ? 'last visit ' + fmt(c.last) : '')]
      .filter(String).join(' &middot; ');
    return '<tr><td style="padding:10px 0;border-bottom:1px solid #D6D0CE;' + F + 'font-size:14px;color:#1A0A0A;line-height:1.5;">' +
      '<b>' + esc_(c.name) + '</b>' + (c.vehicle ? ' &middot; ' + esc_(c.vehicle) : '') + '<br>' +
      when + (detail ? '<br><span style="color:#5C5050;font-size:13px;">' + detail + '</span>' : '') + '<br>' +
      '<span style="color:#5C5050;font-style:italic;font-size:13px;">"' + esc_(msg) + '"</span><br>' +
      (t ? btn('sms:+1' + t + '?&body=' + encodeURIComponent(msg), 'Text') + btn('tel:+1' + t, 'Call') : '') +
      (c.email ? btn('mailto:' + esc_(c.email) + '?subject=' + encodeURIComponent('Olympia Detailing') + '&body=' +
        encodeURIComponent(msg + '\n\nBook online: ' + CONFIG.BOOKING_URL + '\n' + CONFIG.PHONE_DISPLAY), 'Email') : '') +
      btn(rowLink(c), 'Mark reached out') +
      '</td></tr>';
  };
  var overdueWhen = function (c) {
    var d = -daysFrom(c.next);
    return '<span style="color:#7D1E2A;font-weight:bold;">Due ' + fmt(c.next) + ' &middot; ' + plural(d, 'day') + ' overdue</span>';
  };
  var upcomingWhen = function (c) {
    var d = daysFrom(c.next);
    return '<span style="color:#1A0A0A;font-weight:bold;">Due ' + fmtDay(c.next) + ' &middot; ' +
      (d <= 0 ? 'today' : d === 1 ? 'tomorrow' : 'in ' + d + ' days') + '</span>';
  };
  var checkinWhen = function (c) {
    return '<span style="color:#5C5050;font-weight:bold;">' + (c.flag === 'Seasonal' ? 'Seasonal detail' : 'Win back') +
      ' &middot; no visit since ' + fmt(c.last) + '</span>';
  };

  // Gmail clips emails over ~100 KB; past this many rows the rest go to the Due This Week tab.
  var MAX_ROWS = 60, MAX_CHECKIN = 10;
  var more = function (n) { return n > 0 ? note('+ ' + n + ' more on the <a href="' + url + '#gid=' + (ss.getSheetByName(CONFIG.DUE_TAB) || cs).getSheetId() + '" style="color:#7D1E2A;">Due This Week tab</a>.') : ''; };
  var rows = '';
  if (overdue.length) rows += section('OVERDUE CLIENTS', overdue.length) +
    overdue.slice(0, MAX_ROWS).map(function (c) { return clientLine(c, overdueWhen(c)); }).join('') + more(overdue.length - MAX_ROWS);
  var room = Math.max(MAX_ROWS - overdue.length, 15);
  if (upcoming.length) rows += section('DUE IN THE NEXT 7 DAYS', upcoming.length, '#1A0A0A') +
    upcoming.slice(0, room).map(function (c) { return clientLine(c, upcomingWhen(c)); }).join('') + more(upcoming.length - room);
  if (fresh.length) rows += section('NEW LEADS NOT CONTACTED', fresh.length) + fresh.map(function (r) {
    var days = Math.floor((new Date() - r[li('Received')]) / 864e5);
    return leadLine(r, 'In since ' + fmt(r[li('Received')]) + (days >= 1 ? ' (' + plural(days, 'day') + ')' : ' (today)'));
  }).join('');
  if (due.length) rows += section('LEAD FOLLOW-UPS DUE', due.length, '#1A0A0A') + due.map(function (r) {
    return leadLine(r, r[li('Status')] + ' &middot; follow-up ' + fmt(r[li('Follow-up Date')]) + (r[li('Notes')] ? ' &middot; ' + esc_(truncate_(r[li('Notes')], 120)) : ''));
  }).join('');
  if (checkin.length) rows += section('WORTH A CHECK-IN', checkin.length, '#5C5050') +
    checkin.slice(0, MAX_CHECKIN).map(function (c) { return clientLine(c, checkinWhen(c)); }).join('') + more(checkin.length - MAX_CHECKIN);

  var foot = [];
  if (counts['Reached out']) foot.push(plural(counts['Reached out'], 'client') + ' reached out to in the last 7 days (hidden for a week while you wait on a reply).');
  if (counts['Needs cadence']) foot.push('<b>' + plural(counts['Needs cadence'], 'client') + ' still need a cadence.</b> Pick one on the Clients tab and they start showing up here when due.');
  if (counts['Needs last service']) foot.push(plural(counts['Needs last service'], 'client') + ' have a cadence but no Last Service date.');
  rows += '<tr><td style="padding-top:18px;"></td></tr>' + foot.map(note).join('');

  var head = [overdue.length ? overdue.length + ' overdue' : '', upcoming.length ? upcoming.length + ' due this week' : '',
    (fresh.length + due.length) ? plural(fresh.length + due.length, 'lead') : ''].filter(String);
  if (!head.length) head.push(plural(checkin.length, 'check-in'));
  var dateLabel = Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'EEE, MMM d');
  var html = '<table width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;">' +
    '<tr><td style="' + F + 'font-size:18px;font-weight:bold;color:#1A0A0A;padding-bottom:4px;">Follow-Ups &middot; ' + dateLabel + '</td></tr>' +
    '<tr><td style="' + F + 'font-size:14px;color:#5C5050;padding-bottom:4px;">' + head.join(' &middot; ') + '</td></tr>' +
    rows +
    '<tr><td style="padding-top:18px;"><a href="' + url + '" style="display:inline-block;background:#7D1E2A;color:#F5F2F0;padding:12px 22px;text-decoration:none;' + F + 'font-weight:bold;font-size:14px;">Open CRM</a></td></tr></table>';

  var tline = function (c, when) { return c.name + ' ' + (c.phone || '') + ' - ' + when + '\n  "' + clientMessage_(c, c.flag) + '"'; };
  var text = [].concat(
    overdue.slice(0, MAX_ROWS).map(function (c) { return 'OVERDUE: ' + tline(c, 'due ' + fmt(c.next) + ', ' + plural(-daysFrom(c.next), 'day') + ' overdue'); }),
    upcoming.slice(0, room).map(function (c) { return 'DUE SOON: ' + tline(c, 'due ' + fmtDay(c.next)); }),
    fresh.map(function (r) { return 'NEW LEAD: ' + r[li('Name')] + ' ' + r[li('Phone')] + ' ' + r[li('Email')]; }),
    due.map(function (r) { return 'LEAD FOLLOW-UP: ' + r[li('Name')] + ' ' + r[li('Phone')] + ' ' + r[li('Email')]; }),
    checkin.slice(0, MAX_CHECKIN).map(function (c) { return 'CHECK-IN: ' + tline(c, 'last visit ' + fmt(c.last)); }),
    counts['Needs cadence'] ? [counts['Needs cadence'] + ' clients still need a cadence.'] : []
  ).join('\n') + '\n\n' + url;
  MailApp.sendEmail({
    to: CONFIG.ALERT_EMAILS || Session.getEffectiveUser().getEmail(),
    subject: 'Follow-Ups – ' + dateLabel + ' · ' + head.join(', '),
    body: text, htmlBody: html, name: CONFIG.BUSINESS_NAME + ' Follow-Ups'
  });
}


function installDigestTrigger_() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'dailyDigest') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('dailyDigest').timeBased().atHour(CONFIG.DIGEST_HOUR).everyDays(1)
    .inTimezone(CONFIG.TIMEZONE).create();
}

function sortNewestFirst_(sheet) {
  var last = sheet.getLastRow();
  if (last > 2) sheet.getRange(2, 1, last - 1, LEAD_HEADERS.length).sort({ column: 1, ascending: false });
}

function setLeadCell_(leadId, header, value) {
  var sheet = getLeadsSheet_();
  var idCol = LEAD_HEADERS.indexOf('Lead ID') + 1;
  var hit = sheet.getRange(2, idCol, Math.max(sheet.getLastRow() - 1, 1), 1)
    .createTextFinder(leadId).matchEntireCell(true).findNext();
  if (hit) sheet.getRange(hit.getRow(), LEAD_HEADERS.indexOf(header) + 1).setValue(value);
}

function colLetter_(n) {
  var s = '';
  while (n > 0) { var m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); }
  return s;
}

function quoteTab_(name) { return "'" + name.replace(/'/g, "''") + "'"; }

/* ───────────────────────── CLIENT RETENTION ─────────────────────────
 * Clients tab: one row per client. Fill Cadence and Last Service; Next Due and Flag calculate themselves.
 *   Flag = Overdue / Due this week / Seasonal (spring + fall salt season) / Reactivate (90+ days, no schedule)
 *          / Needs cadence / Needs last service / Reached out (contacted in the last 7 days).
 * Imported clients start as "Needs cadence". Pick one and Next Due calculates right away.
 * After a job: update Last Service and Last Package. That resets the clock.
 * After you text a client: set Last Reached Out to today (or tap "Mark reached out" in the 8 AM email).
 * Due This Week tab: live list of everyone flagged, most urgent first.
 * Leads marked Booked are added to Clients automatically.
 */

var CLIENT_HEADERS = [
  'Name', 'Phone', 'Email', 'Vehicle', 'Town', 'Cadence', 'Last Service', 'Last Package',
  'Next Due', 'Flag', 'Status', 'Last Reached Out', 'Notes', 'Client Since', 'Lead ID', 'Client ID',
  'Review', 'Review Asked'
];
var CADENCE_DAYS = [['Weekly', 7], ['Bi-weekly', 14], ['Monthly', 30], ['Every 6 weeks', 42],
  ['Quarterly', 91], ['Seasonal', 182], ['Yearly', 365], ['One-time', '']];
var CLIENT_STATUS = ['Active', 'Paused', 'Lost'];
var FLAG_ORDER = ['Overdue', 'Due this week', 'Seasonal', 'Reactivate', 'Needs cadence', 'Needs last service'];
var SETUP_FLAGS = ['Needs cadence', 'Needs last service'];
var PACKAGES = ['Maintenance Wash', 'Express Detail', 'Performance Detail', 'Signature Detail', 'Elite Detail',
  'Performance Ceramic', 'Signature Ceramic', 'Elite Ceramic', 'Other'];

function setupClients_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = getClientsSheet_();
  var n = CLIENT_HEADERS.length, max = sh.getMaxRows();
  if (sh.getMaxColumns() < n) sh.insertColumnsAfter(sh.getMaxColumns(), n - sh.getMaxColumns());
  var col = function (h) { return CLIENT_HEADERS.indexOf(h) + 1; };
  var L = function (h) { return colLetter_(col(h)); };
  var rng = function (h) { return L(h) + '2:' + L(h); };

  sh.getRange(1, 1, 1, n).setValues([CLIENT_HEADERS])
    .setFontWeight('bold').setBackground('#1A0A0A').setFontColor('#F5F2F0');
  sh.setFrozenRows(1);
  sh.setFrozenColumns(1);

  // Next Due and Flag are live formulas in the header row. Don't type in those two columns.
  var cad = '{' + CADENCE_DAYS.filter(function (c) { return c[1] !== ''; })
    .map(function (c) { return '"' + c[0] + '",' + c[1]; }).join(';') + '}';
  var G = rng('Last Service'), F = rng('Cadence'), I = rng('Next Due'), K = rng('Status'), Lr = rng('Last Reached Out'), A = rng('Name');
  sh.getRange(1, col('Next Due')).setFormula(
    '=ARRAYFORMULA({"Next Due";IF(ISNUMBER(' + G + ')*ISNUMBER(IFERROR(VLOOKUP(' + F + ',' + cad + ',2,FALSE))),' +
    G + '+IFERROR(VLOOKUP(' + F + ',' + cad + ',2,FALSE),0),)})');
  sh.getRange(1, col('Flag')).setFormula(
    '=ARRAYFORMULA({"Flag";IF(' + A + '="",,IF((' + K + '="Paused")+(' + K + '="Lost"),"",' +
    'IF(ISNUMBER(' + Lr + ')*IFERROR(TODAY()-' + Lr + '<7,FALSE),"Reached out",' +
    'IF(' + F + '="","Needs cadence",IF(ISNUMBER(' + G + ')=FALSE,"Needs last service",' +
    'IF(ISNUMBER(' + I + ')*IFERROR(' + I + '<TODAY(),FALSE),"Overdue",' +
    'IF(ISNUMBER(' + I + ')*IFERROR(' + I + '<=TODAY()+7,FALSE),"Due this week",' +
    'IF((ISNUMBER(' + I + ')=FALSE)*IFERROR(TODAY()-' + G + '>=90,FALSE),"Reactivate",' +
    'IF(ISNUMBER(MATCH(MONTH(TODAY()),{3,4,10,11},0))*IFERROR(TODAY()-' + G + '>=120,FALSE),"Seasonal","")))))))))})');

  var dv = function (h, list) {
    sh.getRange(2, col(h), max - 1, 1).setDataValidation(
      SpreadsheetApp.newDataValidation().requireValueInList(list, true).setAllowInvalid(h === 'Last Package').build());
  };
  dv('Cadence', CADENCE_DAYS.map(function (c) { return c[0]; }));
  dv('Status', CLIENT_STATUS);
  dv('Last Package', PACKAGES);
  ['Last Service', 'Last Reached Out', 'Client Since'].forEach(function (h) {
    sh.getRange(2, col(h), max - 1, 1).setNumberFormat('mmm d, yyyy')
      .setDataValidation(SpreadsheetApp.newDataValidation().requireDate().setAllowInvalid(false).build());
  });
  sh.getRange(2, col('Next Due'), max - 1, 1).setNumberFormat('mmm d, yyyy');
  sh.getRange(1, col('Next Due')).setNote('Calculated from Last Service + Cadence. Don\'t type in this column.');
  sh.getRange(1, col('Flag')).setNote('Calculated. Don\'t type in this column.');
  sh.getRange(1, col('Last Reached Out')).setNote('Set to today after you text or call. Hides the client from the list for 7 days.');
  var widths = { 'Name': 150, 'Phone': 120, 'Email': 200, 'Vehicle': 160, 'Town': 120, 'Cadence': 110, 'Last Service': 110,
    'Last Package': 150, 'Next Due': 110, 'Flag': 110, 'Status': 80, 'Last Reached Out': 120, 'Notes': 240 };
  CLIENT_HEADERS.forEach(function (h, i) { if (widths[h]) sh.setColumnWidth(i + 1, widths[h]); });

  var all = sh.getRange(2, 1, max - 1, n), J = '$' + L('Flag') + '2', KS = '$' + L('Status') + '2';
  var r = function (f, bg, font) {
    var b = SpreadsheetApp.newConditionalFormatRule().whenFormulaSatisfied(f).setBackground(bg).setRanges([all]);
    if (font) b.setFontColor(font);
    return b.build();
  };
  sh.setConditionalFormatRules([
    r('=' + J + '="Overdue"', '#F4C7C3'),
    r('=' + J + '="Due this week"', '#FFF6D5'),
    r('=OR(' + J + '="Seasonal",' + J + '="Reactivate")', '#FCE8B2'),
    r('=OR(' + J + '="Needs cadence",' + J + '="Needs last service")', '#E8EAF6'),
    r('=OR(' + KS + '="Paused",' + KS + '="Lost")', '#EEEEEE', '#888080')
  ]);

  // Due This Week: everyone flagged, most urgent first. Column A is the sort key and stays hidden.
  var due = ss.getSheetByName(CONFIG.DUE_TAB) || ss.insertSheet(CONFIG.DUE_TAB, 1);
  due.clear(); due.clearConditionalFormatRules();
  var show = ['Flag', 'Name', 'Phone', 'Vehicle', 'Cadence', 'Next Due', 'Last Service', 'Last Package', 'Town', 'Notes'];
  var C = "'" + CONFIG.CLIENTS_TAB + "'!";
  var order = '{' + FLAG_ORDER.map(function (f) { return '"' + f + '"'; }).join(',') + '}';
  var flagR = C + rng('Flag');
  due.getRange(1, 1, 1, show.length + 1).setValues([['#'].concat(show)])
    .setFontWeight('bold').setBackground('#7D1E2A').setFontColor('#F5F2F0');
  due.getRange('A2').setFormula('=ARRAYFORMULA(IFERROR(SORT(FILTER({MATCH(' + flagR + ',' + order + ',0),' +
    show.map(function (h) { return C + rng(h); }).join(',') + '},ISNUMBER(MATCH(' + flagR + ',' + order + ',0))),1,TRUE,7,TRUE),))');
  due.hideColumns(1);
  due.setFrozenRows(1); due.setFrozenColumns(3);
  due.getRange('G2:H').setNumberFormat('mmm d, yyyy');
  [110, 150, 120, 160, 110, 110, 110, 150, 120, 240].forEach(function (w, i) { due.setColumnWidth(i + 2, w); });
  var dAll = due.getRange('B2:K');
  due.setConditionalFormatRules([
    SpreadsheetApp.newConditionalFormatRule().whenFormulaSatisfied('=$B2="Overdue"').setBackground('#F4C7C3').setRanges([dAll]).build(),
    SpreadsheetApp.newConditionalFormatRule().whenFormulaSatisfied('=$B2="Due this week"').setBackground('#FFF6D5').setRanges([dAll]).build(),
    SpreadsheetApp.newConditionalFormatRule().whenFormulaSatisfied('=OR($B2="Seasonal",$B2="Reactivate")').setBackground('#FCE8B2').setRanges([dAll]).build()
  ]);
  due.getRange('B1').setNote('Updates by itself. To update a client, edit the Clients tab.');
  due.protect().setDescription('Auto-filled from Clients').setWarningOnly(true);

  // Import tab for a Urable (or any) customer CSV.
  var imp = ss.getSheetByName(CONFIG.IMPORT_TAB) || ss.insertSheet(CONFIG.IMPORT_TAB);
  if (imp.getLastRow() === 0) {
    imp.getRange('A1').setValue('Paste your customer export here (File > Import > Upload > "Replace current sheet"), then CRM menu > Import clients.')
      .setFontStyle('italic').setFontColor('#888080');
  }

  // Tab order: Due This Week, Leads, Open Leads, Clients, Import.
  [[CONFIG.DUE_TAB, 1], [CONFIG.LEADS_TAB, 2], [CONFIG.OPEN_TAB, 3], [CONFIG.CLIENTS_TAB, 4], [CONFIG.IMPORT_TAB, 5]].forEach(function (t) {
    var tab = ss.getSheetByName(t[0]);
    if (tab) { ss.setActiveSheet(tab); ss.moveActiveSheet(t[1]); }
  });
  ss.setActiveSheet(due);
}

function getClientsSheet_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  return ss.getSheetByName(CONFIG.CLIENTS_TAB) || ss.insertSheet(CONFIG.CLIENTS_TAB);
}

/** New client rows get an ID, Status Active and Client Since today. */
function onClientEdit_(e) {
  var sh = e.range.getSheet();
  var c = function (h) { return CLIENT_HEADERS.indexOf(h) + 1; };
  for (var r = e.range.getRow(); r <= e.range.getLastRow(); r++) {
    var row = sh.getRange(r, 1, 1, CLIENT_HEADERS.length).getValues()[0];
    if (!row[0]) continue;
    if (!row[c('Client ID') - 1]) sh.getRange(r, c('Client ID')).setValue(newClientId_());
    if (!row[c('Status') - 1]) sh.getRange(r, c('Status')).setValue('Active');
    if (!row[c('Client Since') - 1]) sh.getRange(r, c('Client Since')).setValue(new Date());
    if (row[c('Review') - 1] === 'Asked' && !row[c('Review Asked') - 1]) sh.getRange(r, c('Review Asked')).setValue(new Date());
  }
}

function newClientId_() {
  return 'C' + Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'yyMMdd') + '-' + Math.random().toString(36).slice(2, 7).toUpperCase();
}

/** A lead marked Booked becomes a client (skipped if the email or phone is already on Clients). */
function leadToClient_(leads, r) {
  var v = leads.getRange(r, 1, 1, LEAD_HEADERS.length).getValues()[0];
  var g = function (h) { return v[LEAD_HEADERS.indexOf(h)]; };
  var email = String(g('Email') || '').toLowerCase(), digits = String(g('Phone') || '').replace(/\D/g, '').slice(-10);
  if (findClientRow_(email, digits)) return;
  var sh = getClientsSheet_();
  var row = CLIENT_HEADERS.map(function (h) {
    switch (h) {
      case 'Name': return g('Name') || email;
      case 'Phone': return g('Phone');
      case 'Email': return email;
      case 'Vehicle': return g('Vehicle');
      case 'Status': return 'Active';
      case 'Notes': return 'From website lead. Set Cadence and Last Service after the job.';
      case 'Client Since': return new Date();
      case 'Lead ID': return g('Lead ID');
      case 'Client ID': return newClientId_();
      default: return '';
    }
  });
  writeClientRow_(sh, row);
}

/** Writes values into the first empty row without touching the two formula columns. */
function writeClientRow_(sh, row) {
  var r = sh.getLastRow() + 1;
  if (r > sh.getMaxRows()) sh.insertRowsAfter(sh.getMaxRows(), 50);
  var iDue = CLIENT_HEADERS.indexOf('Next Due');
  sh.getRange(r, 1, 1, iDue).setValues([row.slice(0, iDue).map(safeCell_)]);
  sh.getRange(r, iDue + 3, 1, row.length - iDue - 2).setValues([row.slice(iDue + 2).map(safeCell_)]);
  return r;
}

function findClientRow_(email, digits) {
  var sh = getClientsSheet_();
  var last = sh.getLastRow();
  if (last < 2) return 0;
  var v = sh.getRange(2, 1, last - 1, 3).getValues();
  for (var i = 0; i < v.length; i++) {
    var e = String(v[i][2] || '').toLowerCase(), p = String(v[i][1] || '').replace(/\D/g, '').slice(-10);
    if ((email && e === email) || (digits.length === 10 && p === digits)) return i + 2;
  }
  return 0;
}

function markReachedOut_(clientId) {
  var sh = getClientsSheet_();
  var col = CLIENT_HEADERS.indexOf('Client ID') + 1;
  var hit = sh.getRange(2, col, Math.max(sh.getLastRow() - 1, 1), 1).createTextFinder(clientId).matchEntireCell(true).findNext();
  if (!hit) return false;
  sh.getRange(hit.getRow(), CLIENT_HEADERS.indexOf('Last Reached Out') + 1).setValue(new Date());
  return true;
}

function crmToken_() {
  var props = PropertiesService.getScriptProperties();
  var t = props.getProperty('CRM_TOKEN');
  if (!t) { t = Utilities.getUuid().replace(/-/g, ''); props.setProperty('CRM_TOKEN', t); }
  return t;
}

/** Desktop menu. (Custom menus don't show in the Sheets phone app; everything else works there.) */
function onOpen() {
  SpreadsheetApp.getUi().createMenu('CRM')
    .addItem('Import clients from the Import tab', 'importClients')
    .addItem('Send the 8 AM email now', 'dailyDigest')
    .addItem('Send the Reviews email now', 'reviewsDigest')
    .addItem('Send the Social & Google email now', 'socialDigest')
    .addItem('Process the Urable feed now', 'processUrableFeed')
    .addToUi();
}

/**
 * Reads the Import tab (first row = headers from any export, e.g. Urable customers CSV),
 * matches columns by name, and adds anyone not already on Clients (matched by email or phone).
 */
function importClients() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var imp = ss.getSheetByName(CONFIG.IMPORT_TAB);
  if (!imp || imp.getLastRow() < 2) return say_('The Import tab is empty. Paste or import your CSV there first.');
  var data = imp.getDataRange().getDisplayValues();
  var head = data[0].map(function (h) { return String(h).toLowerCase().trim(); });
  var find = function (words, not) {
    for (var i = 0; i < head.length; i++) {
      var h = head[i];
      if (not && not.some(function (x) { return h.indexOf(x) > -1; })) continue;
      if (words.some(function (w) { return h === w; })) return i;
    }
    for (i = 0; i < head.length; i++) {
      h = head[i];
      if (not && not.some(function (x) { return h.indexOf(x) > -1; })) continue;
      if (words.some(function (w) { return h.indexOf(w) > -1; })) return i;
    }
    return -1;
  };
  var ix = {
    first: find(['first name', 'firstname', 'first']),
    last: find(['last name', 'lastname', 'last'], ['last service', 'last appointment', 'last visit', 'last job', 'last booking']),
    name: find(['name', 'customer', 'full name', 'client'], ['first', 'last', 'company', 'vehicle', 'service', 'package']),
    phone: find(['phone', 'mobile', 'cell']),
    email: find(['email', 'e-mail']),
    vehicle: find(['vehicle', 'car', 'make', 'model']),
    town: find(['city', 'town']),
    address: find(['address', 'street']),
    lastService: find(['last service', 'last appointment', 'last visit', 'last job', 'last booking', 'last completed']),
    lastPackage: find(['last package', 'last service type', 'service', 'package'], ['date', 'last service', 'last appointment']),
    notes: find(['notes', 'note']),
    visits: find(['visits', 'appointments', 'jobs', 'bookings', 'orders', 'visit count', 'total appointments'], ['last', 'first', 'next', 'date', 'spent', 'revenue', '$']),
    firstService: find(['first service', 'first appointment', 'first visit', 'first job', 'first booking', 'customer since', 'created'])
  };
  var sh = getClientsSheet_();
  var added = 0, skipped = 0, batch = [];
  // Existing clients, keyed by email and phone, read once.
  var known = {};
  if (sh.getLastRow() > 1) sh.getRange(2, 1, sh.getLastRow() - 1, 3).getValues().forEach(function (v) {
    var e = String(v[2] || '').toLowerCase(), p = String(v[1] || '').replace(/\D/g, '').slice(-10);
    if (e) known[e] = 1;
    if (p.length === 10) known[p] = 1;
  });
  for (var r = 1; r < data.length; r++) {
    var d = data[r];
    var get = function (k) { return ix[k] > -1 ? String(d[ix[k]] || '').trim() : ''; };
    var name = get('name') || [get('first'), get('last')].join(' ').trim();
    var email = get('email').toLowerCase(), digits = get('phone').replace(/\D/g, '').slice(-10);
    if (!name && !email && !digits) continue;
    if ((email && known[email]) || (digits.length === 10 && known[digits])) { skipped++; continue; }
    if (email) known[email] = 1;
    if (digits.length === 10) known[digits] = 1;
    var ls = get('lastService') ? new Date(get('lastService')) : '';
    if (ls && isNaN(ls)) ls = '';
    var town = get('town') || (get('address').split(',')[1] || '').trim();
    var hint = suggestCadence_(get('firstService'), ls, get('visits'));
    var row = CLIENT_HEADERS.map(function (h) {
      switch (h) {
        case 'Name': return name;
        case 'Phone': return digits.length === 10 ? formatPhone_(digits) : get('phone');
        case 'Email': return email;
        case 'Vehicle': return get('vehicle');
        case 'Town': return town;
        case 'Last Service': return ls;
        case 'Last Package': return get('lastPackage');
        case 'Status': return 'Active';
        case 'Notes': return ['Imported.', hint, get('notes')].filter(String).join(' ');
        case 'Client Since': return new Date();
        case 'Client ID': return newClientId_();
        default: return '';
      }
    });
    batch.push(row);
    added++;
  }
  if (batch.length) {
    var start = sh.getLastRow() + 1, iDue = CLIENT_HEADERS.indexOf('Next Due');
    if (start + batch.length - 1 > sh.getMaxRows()) sh.insertRowsAfter(sh.getMaxRows(), start + batch.length - sh.getMaxRows() + 50);
    sh.getRange(start, 1, batch.length, iDue).setValues(batch.map(function (row) { return row.slice(0, iDue).map(safeCell_); }));
    sh.getRange(start, iDue + 3, batch.length, CLIENT_HEADERS.length - iDue - 2)
      .setValues(batch.map(function (row) { return row.slice(iDue + 2).map(safeCell_); }));
  }
  say_('Imported ' + added + ' client' + (added === 1 ? '' : 's') + (skipped ? ', skipped ' + skipped + ' already on the list' : '') +
    '. Next: set each client\'s Cadence' + (ix.lastService < 0 ? ' and Last Service date' : '') + ' on the Clients tab.');
}

/** From first + last visit dates and visit count, suggest the closest cadence. Returns '' if not enough history. */
function suggestCadence_(firstStr, last, visitsStr) {
  var visits = parseInt(String(visitsStr).replace(/[^0-9]/g, ''), 10);
  var first = firstStr ? new Date(firstStr) : null;
  if (!(last instanceof Date) || !first || isNaN(first) || !(visits >= 2)) {
    return visits === 1 ? 'Suggested cadence: One-time (1 visit).' : '';
  }
  var avg = (last - first) / 864e5 / (visits - 1);
  if (!(avg > 0)) return '';
  var best = CADENCE_DAYS.filter(function (c) { return c[1]; })
    .reduce(function (a, c) { return Math.abs(c[1] - avg) < Math.abs(a[1] - avg) ? c : a; });
  return 'Suggested cadence: ' + best[0] + ' (' + visits + ' visits, about every ' + Math.round(avg) + ' days).';
}

function say_(msg) {
  console.log(msg);
  try { SpreadsheetApp.getUi().alert(msg); } catch (e) { /* run from the editor */ }
}

/** Short, ready-to-send text for each flag. Team voice, assumptive close. */
function clientMessage_(c, flag) {
  var first = greetName_(c.name);
  // "BMW X7, Honda CRV" -> "your vehicles"; drop placeholders like "don't know yet".
  var cars = String(c.vehicle || '').split(/\s*(?:,|&|\/|\band\b)\s*/i)
    .filter(function (v) { return v && !/don'?t know|unknown|^n\/?a$|^tbd$/i.test(v); });
  var many = cars.length > 1 || /^\d+\s/.test(cars[0] || '');
  var car = many ? 'your vehicles' : cars.length ? 'your ' + cars[0] : 'your vehicle';
  var days = nextSlots_();
  var close = 'We have ' + days[0] + ' or ' + days[1] + ' open. Which works better?';
  var month = Number(Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'M'));
  var spring = month >= 2 && month <= 6;
  switch (flag) {
    case 'Overdue':
    case 'Due this week':
      return 'Hi ' + first + ', Olympia Detailing here. ' + cap_(car) + (many ? ' are due for their ' : ' is due for its ') +
        (c.cadence && c.cadence !== 'One-time' ? c.cadence.toLowerCase() + ' ' : '') + 'detail. ' + close;
    case 'Seasonal':
      return 'Hi ' + first + ', Olympia Detailing here. ' + (spring
        ? 'Winter salt is still eating at ' + car + '. Time for the spring decon and protection detail. '
        : 'Salt season is close. Let\'s get protection on ' + car + ' before the trucks roll. ') + close;
    default:
      return 'Hi ' + first + ', Olympia Detailing here. It\'s been a while since we had ' + car +
        ' dialed in. Let\'s get ' + (many ? 'them' : 'it') + ' back to showroom standard. ' + close;
  }
}

function nextSlots_() {
  // Next Thursday and Saturday at least 2 days out.
  var out = [], d = new Date();
  d.setDate(d.getDate() + 2);
  while (out.length < 2) {
    var dow = Number(Utilities.formatDate(d, CONFIG.TIMEZONE, 'u')); // 1=Mon..7=Sun
    if (dow === 4 || dow === 6) out.push(Utilities.formatDate(d, CONFIG.TIMEZONE, 'EEEE M/d') + (dow === 6 ? ' morning' : ''));
    d.setDate(d.getDate() + 1);
  }
  return out;
}

function cap_(s) { return s.charAt(0).toUpperCase() + s.slice(1); }

/* ───────────────────────── URABLE → CRM (via Zapier) ─────────────────────────
 * Zapier's free plan has no webhooks, so each Zap does one thing: add a row to the "Urable Feed" tab.
 *   Zap 1: Urable "New or Updated Customer" → Google Sheets "Create Spreadsheet Row" (Event = Customer)
 *   Zap 2: Urable "Completed Job"           → Google Sheets "Create Spreadsheet Row" (Event = Job Completed)
 * Urable sends money in cents and dates as epoch milliseconds; both are converted here.
 * Urable keeps prospects as customers too (status "new" / "contacted"): those stay on Leads, never Clients.
 * Every 10 minutes processUrableFeed() applies new rows. It ALWAYS looks for the customer first:
 *   1. Clients tab, by email, then by phone (digits only). Found → update that row, never a second one.
 *   2. Leads tab, same match. Found → the lead is marked Booked and becomes a client (no duplicate).
 *   3. Nobody found → new client row ("Needs cadence" until you pick one).
 * A completed job also sets Last Service, Last Package and logs the job in Notes, which resets Next Due.
 * Each feed row gets a Result ("Updated client row 12", "Converted lead row 7", "New client row 380").
 */
var FEED_HEADERS = ['Received', 'Event', 'Name', 'Email', 'Phone', 'Vehicle', 'Service', 'Total (cents)', 'Job Date', 'Urable ID',
  'Urable Status', 'Town', 'Result', 'Processed At'];

function setupFeed_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName(CONFIG.FEED_TAB) || ss.insertSheet(CONFIG.FEED_TAB);
  sh.getRange(1, 1, 1, FEED_HEADERS.length).setValues([FEED_HEADERS])
    .setFontWeight('bold').setBackground('#1A0A0A').setFontColor('#F5F2F0');
  sh.setFrozenRows(1);
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'processUrableFeed') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('processUrableFeed').timeBased().everyMinutes(10).create();
  return sh;
}

function processUrableFeed() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return;
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var feed = ss.getSheetByName(CONFIG.FEED_TAB);
    if (!feed || feed.getLastRow() < 2) return;
    var fi = function (h) { return FEED_HEADERS.indexOf(h); };
    var rows = feed.getRange(2, 1, feed.getLastRow() - 1, FEED_HEADERS.length).getValues();
    var todo = [];
    rows.forEach(function (r, i) {
      if (!r[fi('Processed At')] && (r[fi('Name')] || r[fi('Email')] || r[fi('Phone')])) todo.push(i);
    });
    if (!todo.length) return;

    var cs = getClientsSheet_(), leads = getLeadsSheet_();
    var ci = function (h) { return CLIENT_HEADERS.indexOf(h); };
    var li = function (h) { return LEAD_HEADERS.indexOf(h); };
    var cIdx = indexPeople_(cs, CLIENT_HEADERS.length, ci('Email'), ci('Phone'), ci('Name'));
    var lIdx = indexPeople_(leads, LEAD_HEADERS.length, li('Email'), li('Phone'), li('Name'));

    var seenReviews = {};
    rows.forEach(function (r) {
      if (isReviewEvent_(r[fi('Event')]) && r[fi('Processed At')] && r[fi('Urable ID')]) seenReviews[r[fi('Urable ID')]] = true;
    });

    todo.forEach(function (i) {
      var r = rows[i], out;
      try {
        out = isReviewEvent_(r[fi('Event')]) ? applyReview_(r, fi, cs, ci, seenReviews)
          : applyFeedRow_(r, fi, cs, leads, ci, li, cIdx, lIdx);
      } catch (err) {
        out = 'Error: ' + err.message;
        console.error('processUrableFeed row ' + (i + 2), err);
      }
      feed.getRange(i + 2, fi('Result') + 1, 1, 2).setValues([[out, new Date()]]);
      if (!r[fi('Received')]) feed.getRange(i + 2, fi('Received') + 1).setValue(new Date());
    });
  } finally {
    lock.releaseLock();
  }
}

/** email → row, phone10 → row, name → row for a tab (first match wins = oldest row). */
function indexPeople_(sh, width, eCol, pCol, nCol) {
  var idx = { email: {}, phone: {}, name: {} }, last = sh.getLastRow();
  if (last < 2) return idx;
  sh.getRange(2, 1, last - 1, width).getValues().forEach(function (v, k) {
    addToIndex_(idx, k + 2, v[eCol], v[pCol], v[nCol]);
  });
  return idx;
}

function addToIndex_(idx, row, email, phone, name) {
  var e = normEmail_(email), p = normPhone_(phone), n = String(name || '').trim().toLowerCase();
  if (e && !idx.email[e]) idx.email[e] = row;
  if (p && !idx.phone[p]) idx.phone[p] = row;
  if (n && !idx.name[n]) idx.name[n] = row;
}

/** Email first, then phone. Name only when the Urable record has neither. */
function matchPerson_(idx, email, phone, name) {
  var e = normEmail_(email), p = normPhone_(phone);
  if (e && idx.email[e]) return idx.email[e];
  if (p && idx.phone[p]) return idx.phone[p];
  if (!e && !p && name && idx.name[String(name).trim().toLowerCase()]) return idx.name[String(name).trim().toLowerCase()];
  return 0;
}

/* Google reviews arrive on the same feed (Event "Google Review", Name = reviewer, Urable ID = review ID). */
function isReviewEvent_(ev) { return /review/i.test(String(ev || '')); }

function nameTokens_(s) {
  return String(s || '').toLowerCase().replace(/[^a-z\s'-]/g, ' ').replace(/['-]/g, '')
    .split(/\s+/).filter(function (t) { return t && !/^(mr|mrs|ms|miss|dr|jr|sr|ii|iii)$/.test(t); });
}

/**
 * Finds the client who left a review. Full name first, then first name + last initial ("Kristen V."),
 * then first name alone. Ties go to clients marked Asked; still tied = unmatched (jp decides).
 * Returns { row } or { why }.
 */
function matchReviewer_(name, clients, ci) {
  var t = nameTokens_(name);
  if (!t.length || /^a google user$/i.test(String(name).trim())) return { why: 'anonymous reviewer' };
  var first = t[0], last = t.length > 1 ? t[t.length - 1] : '';
  var pick = function (test, needAsked) {
    var hits = [];
    clients.forEach(function (r, i) {
      var c = nameTokens_(r[ci('Name')]);
      if (c.length && test(c)) hits.push({ row: i + 2, asked: r[ci('Review')] === 'Asked', done: r[ci('Review')] === 'Reviewed' });
    });
    var open = hits.filter(function (h) { return !h.done; });
    if (open.length) hits = open;
    if (hits.length > 1) hits = hits.filter(function (h) { return h.asked; });
    if (needAsked) hits = hits.filter(function (h) { return h.asked; });
    return hits.length === 1 ? hits[0].row : 0;
  };
  var row = 0;
  if (last && last.length > 1) row = pick(function (c) { return c[0] === first && c[c.length - 1] === last; });
  if (!row && last) row = pick(function (c) { return c[0] === first && c.length > 1 && c[c.length - 1].charAt(0) === last.charAt(0); });
  if (!row) row = pick(function (c) { return c[0] === first; }, true); // first name alone: only someone you asked
  return row ? { row: row } : { why: 'no confident match' };
}

function applyReview_(r, fi, cs, ci, seen) {
  var id = r[fi('Urable ID')];
  if (id && seen[id]) return 'Duplicate review, skipped';
  if (id) seen[id] = true;
  var tab = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(REVIEWS_TAB), counted = '';
  if (tab) {
    var cur = tab.getRange('B1').getValue();
    if (typeof cur === 'number') { tab.getRange('B1').setValue(cur + 1); counted = ' · count ' + (cur + 1); }
  }
  var last = cs.getLastRow();
  var clients = last >= 2 ? cs.getRange(2, 1, last - 1, CLIENT_HEADERS.length).getValues() : [];
  var m = matchReviewer_(r[fi('Name')], clients, ci);
  if (!m.row) return 'Unmatched review (' + m.why + ')' + counted;
  cs.getRange(m.row, ci('Review') + 1).setValue('Reviewed');
  return 'Reviewed: ' + clients[m.row - 2][ci('Name')] + ' (client row ' + m.row + ')' + counted;
}

function normEmail_(e) { return String(e || '').trim().toLowerCase(); }
function normPhone_(p) { var d = String(p || '').replace(/\D/g, ''); return d.length >= 10 ? d.slice(-10) : ''; }

function applyFeedRow_(r, fi, cs, leads, ci, li, cIdx, lIdx) {
  var event = String(r[fi('Event')] || '').toLowerCase();
  var isJob = /job|complete|paid/.test(event);
  var name = clean_(r[fi('Name')]), email = normEmail_(r[fi('Email')]), phone = String(r[fi('Phone')] || '').trim();
  var vehicle = clean_(r[fi('Vehicle')]), town = clean_(r[fi('Town')]);
  var ustatus = String(r[fi('Urable Status')] || '').trim().toLowerCase();
  var result;

  // A Urable prospect (not a paying customer yet) belongs on Leads, unless they're already a client.
  if (!isJob && ustatus && ustatus !== 'existing' && !matchPerson_(cIdx, email, phone, name)) {
    return upsertProspect_(r, fi, leads, li, lIdx, name, email, phone, vehicle, ustatus);
  }

  var row = matchPerson_(cIdx, email, phone, name);
  if (row) {
    // Existing client: fill blanks only, never overwrite what you typed.
    var cur = cs.getRange(row, 1, 1, CLIENT_HEADERS.length).getValues()[0];
    var fill = function (h, v) { if (v && !cur[ci(h)]) cs.getRange(row, ci(h) + 1).setValue(safeCell_(v)); };
    fill('Name', name); fill('Email', email); fill('Phone', phone ? formatPhone_(phone) : ''); fill('Vehicle', vehicle); fill('Town', town);
    result = 'Updated client row ' + row;
  } else {
    var lrow = matchPerson_(lIdx, email, phone, name);
    var lv = lrow ? leads.getRange(lrow, 1, 1, LEAD_HEADERS.length).getValues()[0] : null;
    var nc = CLIENT_HEADERS.map(function (h) {
      switch (h) {
        case 'Name': return name || (lv && lv[li('Name')]) || email;
        case 'Phone': return phone ? formatPhone_(phone) : (lv ? lv[li('Phone')] : '');
        case 'Email': return email || (lv ? normEmail_(lv[li('Email')]) : '');
        case 'Vehicle': return vehicle || (lv ? lv[li('Vehicle')] : '');
        case 'Town': return town;
        case 'Status': return 'Active';
        case 'Notes': return lrow ? (lv[li('Source')] === IMPORT_SOURCE ? 'Urable prospect, now a customer.' : 'From website lead, now a Urable customer.') : 'Added from Urable.';
        case 'Client Since': return new Date();
        case 'Lead ID': return lv ? lv[li('Lead ID')] : (r[fi('Urable ID')] ? 'U-' + r[fi('Urable ID')] : '');
        case 'Client ID': return newClientId_();
        default: return '';
      }
    });
    row = writeClientRow_(cs, nc);
    addToIndex_(cIdx, row, nc[ci('Email')], nc[ci('Phone')], nc[ci('Name')]);
    if (lrow) {
      // Mark the lead Booked directly (a script edit doesn't fire onEdit, so no second client gets made).
      leads.getRange(lrow, li('Status') + 1).setValue('Booked');
      if (!lv[li('Contacted On')]) leads.getRange(lrow, li('Contacted On') + 1).setValue(new Date());
      result = 'Converted lead row ' + lrow + ' to client row ' + row;
    } else {
      result = 'New client row ' + row;
    }
  }

  if (isJob) {
    var d = toDate_(r[fi('Job Date')]);
    var svc = clean_(r[fi('Service')]);
    var pkg = matchPackage_(svc);
    var cents = Number(String(r[fi('Total (cents)')]).replace(/[^\d.]/g, ''));
    var total = cents ? (cents / 100).toFixed(cents % 100 ? 2 : 0) : '';
    cs.getRange(row, ci('Last Service') + 1).setValue(d);
    if (pkg || svc) cs.getRange(row, ci('Last Package') + 1).setValue(safeCell_(pkg || truncate_(svc, 60)));
    var notesCell = cs.getRange(row, ci('Notes') + 1);
    var line = Utilities.formatDate(d, CONFIG.TIMEZONE, 'M/d/yy') + ': ' + (svc || 'job') + (total ? ' $' + total : '') + '.';
    notesCell.setValue(safeCell_(truncate_((line + ' ' + String(notesCell.getValue() || '')).trim(), 500)));
    result += ' · job logged ' + Utilities.formatDate(d, CONFIG.TIMEZONE, 'MMM d');
  }
  return result;
}

/** Urable dates arrive as epoch ms (number or digits); Zapier may also send ISO text. Blank/bad → now. */
function toDate_(v) {
  if (v instanceof Date) return v;
  var s = String(v || '').trim();
  var d = /^\d{10,13}$/.test(s) ? new Date(Number(s) * (s.length === 10 ? 1000 : 1)) : s ? new Date(s) : new Date();
  return isNaN(d) ? new Date() : d;
}

/** Prospect from Urable: fill blanks on the matching lead, or add one (shows in the 8 AM email tomorrow). */
function upsertProspect_(r, fi, leads, li, lIdx, name, email, phone, vehicle, ustatus) {
  var lrow = matchPerson_(lIdx, email, phone, name);
  if (lrow) {
    var cur = leads.getRange(lrow, 1, 1, LEAD_HEADERS.length).getValues()[0];
    var fill = function (h, v) { if (v && !cur[li(h)]) leads.getRange(lrow, li(h) + 1).setValue(safeCell_(v)); };
    fill('Name', name); fill('Email', email); fill('Phone', phone ? formatPhone_(phone) : ''); fill('Vehicle', vehicle);
    return 'Matched lead row ' + lrow + ' (Urable prospect)';
  }
  var fu = new Date(); fu.setDate(fu.getDate() + 1); fu.setHours(0, 0, 0, 0);
  var row = LEAD_HEADERS.map(function (h) {
    switch (h) {
      case 'Received': return new Date();
      case 'Source': return IMPORT_SOURCE;
      case 'Status': return ustatus === 'contacted' ? 'Contacted' : 'New';
      case 'Name': return name;
      case 'Email': return email;
      case 'Phone': return phone ? formatPhone_(phone) : '';
      case 'Vehicle': return vehicle;
      case 'Customer Email': return 'Not sent (Urable)';
      case 'Lead ID': return r[fi('Urable ID')] ? 'U-' + r[fi('Urable ID')] : '';
      case 'Notes': return 'Added in Urable (status: ' + ustatus + ').';
      case 'Follow-up Date': return fu;
      default: return '';
    }
  }).map(safeCell_);
  leads.appendRow(row);
  var n = leads.getLastRow();
  addToIndex_(lIdx, n, email, phone, name);
  return 'New lead row ' + n + ' (Urable prospect)';
}

/** "Signature Detail Package - SUV" → "Signature Detail". Ceramic names checked first. */
function matchPackage_(svc) {
  var s = String(svc || '').toLowerCase();
  if (!s) return '';
  var tiers = ['elite', 'signature', 'performance'];
  for (var i = 0; i < tiers.length; i++) {
    if (s.indexOf(tiers[i]) > -1) return cap_(tiers[i]) + (/ceramic|coating/.test(s) ? ' Ceramic' : ' Detail');
  }
  if (s.indexOf('express') > -1) return 'Express Detail';
  if (/maint|wash/.test(s)) return 'Maintenance Wash';
  return '';
}

/* ───────────────────────── GOOGLE REVIEWS ─────────────────────────
 * Goal: 100 Google reviews by Dec 31, 2027 and 200 by Dec 31, 2028.
 * Reviews tab: type the current Google review count in B1 and your review link in B2.
 *   Below that, a live list of every client who hasn't left a review, most recent service first.
 * Clients tab, Review column: Asked / Reviewed / Won't review. Picking "Asked" stamps Review Asked.
 * Daily email "Reviews – <date>": goal pace plus the next clients to ask, with a one-tap Text.
 */
var REVIEW_GOALS = [[100, '2027-12-31'], [200, '2028-12-31']];
var REVIEW_STATUS = ['Asked', 'Reviewed', "Won't review"];
var REVIEW_DAILY = 10;      // fresh asks per email
var REVIEW_NUDGE_DAYS = 14; // one reminder this long after asking
var REVIEWS_TAB = 'Reviews';

function setupReviews_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var cs = getClientsSheet_(), max = cs.getMaxRows();
  var col = function (h) { return CLIENT_HEADERS.indexOf(h) + 1; };
  cs.getRange(2, col('Review'), max - 1, 1).setDataValidation(
    SpreadsheetApp.newDataValidation().requireValueInList(REVIEW_STATUS, true).setAllowInvalid(false).build());
  cs.getRange(2, col('Review Asked'), max - 1, 1).setNumberFormat('mmm d, yyyy')
    .setDataValidation(SpreadsheetApp.newDataValidation().requireDate().setAllowInvalid(false).build());
  cs.getRange(1, col('Review')).setNote('Asked / Reviewed / Won\'t review. Picking Asked stamps Review Asked with today.');
  cs.setColumnWidth(col('Review'), 110); cs.setColumnWidth(col('Review Asked'), 110);

  var sh = ss.getSheetByName(REVIEWS_TAB) || ss.insertSheet(REVIEWS_TAB, 1);
  var keep = sh.getRange('B1:B2').getValues(); // count and link survive a re-run
  sh.clear(); sh.clearConditionalFormatRules();
  sh.getProtections(SpreadsheetApp.ProtectionType.SHEET).forEach(function (p) { p.remove(); });
  var C = quoteTab_(CONFIG.CLIENTS_TAB) + '!';
  var r = function (h) { var L = colLetter_(col(h)); return C + L + '2:' + L; };
  sh.getRange('A1:A2').setValues([['Google reviews now'], ['Review link']]).setFontWeight('bold');
  sh.getRange('B1:B2').setValues(keep).setBackground('#FFF6D5');
  sh.getRange('C1').setValue('← update this number when you check Google').setFontColor('#888080').setFontStyle('italic');
  sh.getRange('C2').setValue('← paste your "Get more reviews" link from Google Business Profile').setFontColor('#888080').setFontStyle('italic');
  REVIEW_GOALS.forEach(function (g, i) {
    var row = 3 + i, end = 'DATE(' + g[1].replace(/-/g, ',').replace(/,0/g, ',') + ')';
    sh.getRange(row, 1).setValue('Goal ' + g[0] + ' by ' + Utilities.formatDate(new Date(g[1] + 'T12:00:00'), CONFIG.TIMEZONE, 'MMM d, yyyy')).setFontWeight('bold');
    sh.getRange(row, 2).setFormula('=IF(B1="","",TEXT(MIN(B1/' + g[0] + ',1),"0%"))');
    sh.getRange(row, 3).setFormula('=IF(B1="","",IF(B1>=' + g[0] + ',"Hit it",' +
      '"Need "&(' + g[0] + '-B1)&" more · "&TEXT((' + g[0] + '-B1)/MAX(1,(' + end + '-TODAY())/30.44),"0.0")&" a month"))');
  });
  var show = ['Name', 'Phone', 'Email', 'Vehicle', 'Last Service', 'Last Package', 'Review', 'Review Asked', 'Town'];
  sh.getRange(6, 1, 1, show.length).setValues([show]).setFontWeight('bold').setBackground('#7D1E2A').setFontColor('#F5F2F0');
  sh.getRange('A7').setFormula('=IFERROR(SORT(FILTER({' + show.map(r).join(',') + '},' +
    r('Name') + '<>"",' + r('Review') + '<>"Reviewed",' + r('Review') + '<>"Won\'t review",' + r('Status') + '<>"Lost"),5,FALSE),"Everyone has left a review.")');
  sh.getRange('E7:E').setNumberFormat('mmm d, yyyy'); sh.getRange('H7:H').setNumberFormat('mmm d, yyyy');
  [150, 120, 200, 160, 110, 150, 100, 110, 120].forEach(function (w, i) { sh.setColumnWidth(i + 1, w); });
  sh.setColumnWidth(3, 200);
  sh.setFrozenRows(6);
  sh.getRange('A5').setValue('Haven\'t left a review yet, most recent service first. Mark them on the Clients tab, Review column.')
    .setFontColor('#888080').setFontStyle('italic');
  var Fd = quoteTab_(CONFIG.FEED_TAB) + '!', fc = function (h) { var L = colLetter_(FEED_HEADERS.indexOf(h) + 1); return Fd + L + '2:' + L; };
  sh.getRange('K5').setValue('Match these by hand: set the client to Reviewed on the Clients tab.').setFontColor('#888080').setFontStyle('italic');
  sh.getRange('K6:N6').setValues([['Unmatched Google reviews (30 days)', 'Received', 'Stars', 'Comment']])
    .setFontWeight('bold').setBackground('#1A0A0A').setFontColor('#F5F2F0');
  sh.getRange('K7').setFormula('=IFERROR(SORT(FILTER({' + fc('Name') + ',' + fc('Received') + ',' + fc('Urable Status') + ',' + fc('Service') + '},' +
    'REGEXMATCH(' + fc('Event') + ',"(?i)review"),LEFT(' + fc('Result') + ',9)="Unmatched",' + fc('Received') + '>=TODAY()-30),2,FALSE),"None")');
  sh.getRange('L7:L').setNumberFormat('mmm d, yyyy');
  sh.setColumnWidth(11, 220); sh.setColumnWidth(12, 110); sh.setColumnWidth(13, 70); sh.setColumnWidth(14, 280);
  sh.setConditionalFormatRules([SpreadsheetApp.newConditionalFormatRule().whenFormulaSatisfied('=$G7="Asked"')
    .setBackground('#EEEEEE').setRanges([sh.getRange('A7:I')]).build()]);
  installReviewTrigger_();
}

function installReviewTrigger_() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'reviewsDigest') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('reviewsDigest').timeBased().atHour(CONFIG.DIGEST_HOUR).nearMinute(15).everyDays(1)
    .inTimezone(CONFIG.TIMEZONE).create();
}

/** Pace toward the current goal: { goal, by, need, perMonth } or null when every goal is hit. */
function reviewPace_(count, now) {
  for (var i = 0; i < REVIEW_GOALS.length; i++) {
    var g = REVIEW_GOALS[i], end = new Date(g[1] + 'T23:59:59');
    if (count >= g[0] || end < now) continue;
    var months = Math.max(1, (end - now) / (30.44 * 864e5));
    return { goal: g[0], by: end, need: g[0] - count, perMonth: Math.ceil((g[0] - count) / months * 10) / 10 };
  }
  return null;
}

/** Clients to ask, newest service first: { fresh: never asked, nudge: asked 14+ days ago, no review }. */
function reviewQueue_(rows, now) {
  var ci = function (h) { return CLIENT_HEADERS.indexOf(h); };
  var fresh = [], nudge = [];
  rows.forEach(function (r, i) {
    if (!r[ci('Name')] || r[ci('Status')] === 'Lost') return;
    var st = r[ci('Review')], asked = r[ci('Review Asked')];
    var c = { name: r[ci('Name')], phone: r[ci('Phone')], email: r[ci('Email')], vehicle: r[ci('Vehicle')],
      last: r[ci('Last Service')], pkg: r[ci('Last Package')], asked: asked, row: i + 2 };
    if (!st) fresh.push(c);
    else if (st === 'Asked' && asked instanceof Date && (now - asked) / 864e5 >= REVIEW_NUDGE_DAYS &&
      (now - asked) / 864e5 < REVIEW_NUDGE_DAYS * 2) nudge.push(c);
  });
  var recent = function (a, b) {
    var x = a.last instanceof Date ? a.last.getTime() : 0, y = b.last instanceof Date ? b.last.getTime() : 0;
    return y - x;
  };
  return { fresh: fresh.sort(recent), nudge: nudge.sort(recent) };
}

function reviewMessage_(c, link, nudge) {
  var first = greetName_(c.name);
  var cars = String(c.vehicle || '').split(/\s*(?:,|&|\/|\band\b)\s*/i)
    .filter(function (v) { return v && !/don'?t know|unknown|^n\/?a$|^tbd$/i.test(v); });
  var car = cars.length > 1 ? 'your vehicles' : cars.length ? 'your ' + cars[0] : 'your vehicle';
  var tail = link ? ' ' + link : ' Search "Olympia Detailing" on Google.';
  if (nudge) return 'Hi ' + first + ', Olympia Detailing here. If you have 30 seconds, a Google review would mean a lot to our team.' + tail;
  return 'Hi ' + first + ', Olympia Detailing here. Thank you for trusting us with ' + car +
    '. If we earned 5 stars, a quick Google review helps other Main Line drivers find us.' + tail;
}

/** Daily "Reviews" email: goal pace, then who to ask today. Sends nothing when nobody is left to ask. */
function reviewsDigest() {
  var ss = SpreadsheetApp.getActiveSpreadsheet(), url = ss.getUrl();
  var tab = ss.getSheetByName(REVIEWS_TAB);
  var count = tab ? Number(tab.getRange('B1').getValue()) || 0 : 0;
  var link = tab ? String(tab.getRange('B2').getValue() || '').trim() : '';
  var cs = getClientsSheet_(), cl = cs.getLastRow(), now = new Date();
  var rows = cl >= 2 ? cs.getRange(2, 1, cl - 1, CLIENT_HEADERS.length).getValues() : [];
  var q = reviewQueue_(rows, now);
  var reviewed = rows.filter(function (r) { return r[CLIENT_HEADERS.indexOf('Review')] === 'Reviewed'; }).length;
  // Reviews from the last day that couldn't be matched to a client.
  var feed = ss.getSheetByName(CONFIG.FEED_TAB), unmatched = [];
  var fi = function (h) { return FEED_HEADERS.indexOf(h); };
  if (feed && feed.getLastRow() >= 2) feed.getRange(2, 1, feed.getLastRow() - 1, FEED_HEADERS.length).getValues().forEach(function (r) {
    var at = r[fi('Processed At')];
    if (isReviewEvent_(r[fi('Event')]) && /^Unmatched/.test(r[fi('Result')]) && at instanceof Date && now - at < 26 * 36e5) unmatched.push(r);
  });
  if (!q.fresh.length && !q.nudge.length && !unmatched.length) return;

  var F = 'font-family:Helvetica,Arial,sans-serif;';
  var fmt = function (d) { return d instanceof Date ? Utilities.formatDate(d, CONFIG.TIMEZONE, 'MMM d, yyyy') : ''; };
  var tel10 = function (p) { return String(p || '').replace(/\D/g, '').slice(-10); };
  var btn = function (href, label) {
    return '<a href="' + href + '" style="display:inline-block;border:1px solid #C8C0BC;color:#1A0A0A;padding:6px 12px;margin:6px 6px 0 0;text-decoration:none;font-size:13px;font-weight:bold;">' + label + '</a>';
  };
  var section = function (title, n) {
    return '<tr><td style="padding:22px 0 4px;' + F + 'font-size:12px;letter-spacing:1px;color:#7D1E2A;font-weight:bold;border-bottom:2px solid #7D1E2A;">' + title + ' (' + n + ')</td></tr>';
  };
  var note = function (s) { return '<tr><td style="padding:10px 0;' + F + 'font-size:13px;color:#5C5050;">' + s + '</td></tr>'; };
  var cell = function (c) {
    return url.replace(/\/edit.*$/, '') + '/edit#gid=' + cs.getSheetId() + '&range=' + colLetter_(CLIENT_HEADERS.indexOf('Review') + 1) + c.row;
  };
  var line = function (c, nudge) {
    var t = tel10(c.phone), msg = reviewMessage_(c, link, nudge);
    var when = nudge ? 'Asked ' + fmt(c.asked) + ', no review yet' :
      (c.last instanceof Date ? 'Last service ' + fmt(c.last) + (c.pkg ? ' &middot; ' + esc_(c.pkg) : '') : 'No service date on file');
    return '<tr><td style="padding:10px 0;border-bottom:1px solid #D6D0CE;' + F + 'font-size:14px;color:#1A0A0A;line-height:1.5;">' +
      '<b>' + esc_(c.name) + '</b>' + (c.vehicle ? ' &middot; ' + esc_(c.vehicle) : '') + '<br>' +
      '<span style="color:#5C5050;font-size:13px;">' + when + '</span><br>' +
      '<span style="color:#5C5050;font-style:italic;font-size:13px;">"' + esc_(msg) + '"</span><br>' +
      (t ? btn('sms:+1' + t + '?&body=' + encodeURIComponent(msg), 'Text') : '') +
      (c.email ? btn('mailto:' + esc_(c.email) + '?subject=' + encodeURIComponent('Thank you from Olympia Detailing') +
        '&body=' + encodeURIComponent(msg + '\n\nThe Olympia Detailing Team\n' + CONFIG.PHONE_DISPLAY), 'Email') : '') +
      btn(cell(c), nudge ? 'Mark reviewed' : 'Mark asked') + '</td></tr>';
  };

  var pace = reviewPace_(count, now);
  var goalLine = !count ? '<b>Add your current Google review count</b> in B1 of the Reviews tab to track the 100 and 200 goals.' :
    pace ? '<b>' + count + ' of ' + pace.goal + ' Google reviews.</b> ' + pace.need + ' to go by ' + fmt(pace.by) +
      ', about ' + pace.perMonth + ' a month.' : '<b>' + count + ' Google reviews.</b> Every goal hit.';
  var fresh = q.fresh.slice(0, REVIEW_DAILY);
  var rows2 = note(goalLine) +
    (link ? '' : note('<b>Add your Google review link</b> in B2 of the Reviews tab so every text includes it.')) +
    (unmatched.length ? section('NEW REVIEWS TO MATCH', unmatched.length) + unmatched.map(function (r) {
      return '<tr><td style="padding:10px 0;border-bottom:1px solid #D6D0CE;' + F + 'font-size:14px;color:#1A0A0A;line-height:1.5;"><b>' +
        esc_(r[fi('Name')]) + '</b>' + (r[fi('Urable Status')] ? ' &middot; ' + esc_(r[fi('Urable Status')]) : '') +
        (r[fi('Service')] ? '<br><span style="color:#5C5050;font-style:italic;font-size:13px;">"' + esc_(truncate_(String(r[fi('Service')]), 160)) + '"</span>' : '') +
        '<br><span style="color:#5C5050;font-size:13px;">Couldn\'t tell which client this is. Set them to Reviewed on the Clients tab.</span></td></tr>';
    }).join('') : '') +
    (fresh.length ? section('ASK TODAY, MOST RECENT SERVICE FIRST', fresh.length) + fresh.map(function (c) { return line(c, false); }).join('') : '') +
    (q.nudge.length ? section('ONE REMINDER', q.nudge.length) + q.nudge.map(function (c) { return line(c, true); }).join('') : '') +
    note(q.fresh.length + ' clients haven\'t been asked yet' + (reviewed ? ' &middot; ' + reviewed + ' marked Reviewed' : '') +
      '. Full list, newest service first, on the <a href="' + url + '#gid=' + (tab || cs).getSheetId() + '" style="color:#7D1E2A;">Reviews tab</a>.');
  var date = Utilities.formatDate(now, CONFIG.TIMEZONE, 'EEE, MMM d');
  var subject = 'Reviews – ' + date + (count ? ' · ' + count + (pace ? '/' + pace.goal : '') : '') + ' · ' + (fresh.length + q.nudge.length) + ' to ask';
  var html = '<table width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;">' +
    '<tr><td style="' + F + 'font-size:18px;font-weight:bold;color:#1A0A0A;padding-bottom:4px;">Reviews &middot; ' + date + '</td></tr>' + rows2 +
    '<tr><td style="padding-top:18px;"><a href="' + url + '#gid=' + (tab || cs).getSheetId() + '" style="display:inline-block;background:#7D1E2A;color:#F5F2F0;padding:12px 22px;text-decoration:none;' + F + 'font-weight:bold;font-size:14px;">Open Reviews tab</a></td></tr></table>';
  var text = [goalLine.replace(/<[^>]+>/g, '')].concat(
    fresh.map(function (c) { return 'ASK: ' + c.name + ' ' + (c.phone || '') + '\n  "' + reviewMessage_(c, link, false) + '"'; }),
    q.nudge.map(function (c) { return 'REMINDER: ' + c.name + ' ' + (c.phone || '') + '\n  "' + reviewMessage_(c, link, true) + '"'; })
  ).join('\n') + '\n\n' + url;
  MailApp.sendEmail({
    to: CONFIG.ALERT_EMAILS || Session.getEffectiveUser().getEmail(),
    subject: subject, body: text, htmlBody: html, name: CONFIG.BUSINESS_NAME + ' Reviews'
  });
}

/* ───────────────────────── SOCIAL & GOOGLE UPDATES + GOALS ─────────────────────────
 * Daily email "Social & Google Updates – <date>": a reminder to post a photo to Google Business Profile,
 * plus one Instagram story or reel idea (they alternate) with a ready caption.
 * Each task is logged on the Social Log tab with a Done checkbox. Tap "Mark done" in the email to tick it.
 * Goals tab: every target in one place (reviews, GBP, Instagram, room for YouTube). Edit the Target column freely.
 */
var SOCIAL_TAB = 'Social Log';
var GOALS_TAB = 'Goals';
var SOCIAL_HEADERS = ['Date', 'Channel', 'Task', 'Caption', 'Done'];
// Mon..Sun. Instagram alternates story and reel: 4 stories, 3 reels a week.
var IG_PLAN = ['IG Story', 'IG Reel', 'IG Story', 'IG Reel', 'IG Story', 'IG Reel', 'IG Story'];
var GBP_REMINDER = 'Post one photo from a recent job to your Google Business Profile.';
var WEEKLY_GOALS = [ // [goal, channel on Social Log, default weekly target]
  ['Google Business Profile photos', 'GBP Photo', 5],
  ['Instagram reels', 'IG Reel', 3],
  ['Instagram stories', 'IG Story', 4]
];

// [task, caption]. Picked by day of year so nothing repeats for weeks. Winter adds salt content.
var SOCIAL_IDEAS = {
  'IG Reel': [
    ['Water beading clip on a ceramic-coated hood (spray bottle or hose).', 'This is what hydrophobic looks like. Ceramic coating, 3 to 10 years of protection.'],
    ['15-second before/after with a hard cut on the beat.', 'Wait for it. Full interior reset.'],
    ['Foam cannon pass, slow motion.', 'Foam bath therapy. Every Olympia wash starts here.'],
    ['Carpet extraction clip: the dirty water stripe.', 'Oddly satisfying. Deep shampoo and extraction.'],
    ['Day-in-the-life: van arrives, set-up, finished car, 3 clips.', 'Mobile detailing, start to finish. We come to you.'],
    ['Paint correction 50/50: tape line, polish one side.', '50/50. Swirls out, gloss back.']
  ],
  'IG Story': [
    ['Behind the scenes of today\'s job, 2-3 clips. Add a poll: "Guess the hours."', 'On site in {town} today.'],
    ['Post today\'s open slots with a link sticker to booking.', 'Two openings this week. Tap to book.'],
    ['Quick tip story: how to wash a ceramic-coated car between details.', 'Ceramic care tip: pH-neutral soap, two buckets, no automatic washes.'],
    ['Reshare a client tag or a recent review screenshot.', 'Thank you! Reviews like this keep us going.'],
    ['Before/after slider story of one detail.', 'Swipe-worthy. Before and after.'],
    ['Q&A sticker: "Ask me anything about detailing."', 'Ask me anything. Ceramic, paint, interiors.']
  ],
  winter: [
    ['IG Reel', 'Undercarriage or wheel-well rinse showing salt runoff.', 'Road salt eats cars. Winter decon gets it off before it gets in.'],
    ['IG Story', 'Poll: "When did you last wash off the salt?"', 'Salt season check-in. Your car needs a rinse more than you think.']
  ]
};

function setupSocial_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var log = ss.getSheetByName(SOCIAL_TAB) || ss.insertSheet(SOCIAL_TAB);
  log.getRange(1, 1, 1, SOCIAL_HEADERS.length).setValues([SOCIAL_HEADERS])
    .setFontWeight('bold').setBackground('#1A0A0A').setFontColor('#F5F2F0');
  log.setFrozenRows(1);
  log.getRange('A2:A').setNumberFormat('ddd mmm d, yyyy');
  log.getRange('B2:B').setDataValidation(SpreadsheetApp.newDataValidation()
    .requireValueInList(['GBP Photo', 'IG Reel', 'IG Story', 'IG Post', 'YouTube'], true).build());
  // Keep only real task rows (drops blank checkbox-only rows) and give each one a checkbox.
  var last = log.getLastRow();
  if (last >= 2) {
    var keep = log.getRange(2, 1, last - 1, SOCIAL_HEADERS.length).getValues().filter(function (r) { return r[0] || r[1]; });
    log.getRange(2, 1, last - 1, SOCIAL_HEADERS.length).clearContent().clearDataValidations();
    if (keep.length) {
      log.getRange(2, 1, keep.length, SOCIAL_HEADERS.length).setValues(keep);
      log.getRange(2, 5, keep.length, 1).insertCheckboxes();
      log.getRange(2, 5, keep.length, 1).setValues(keep.map(function (r) { return [r[4] === true]; }));
    }
  }
  log.getRange('B2:B').setDataValidation(SpreadsheetApp.newDataValidation()
    .requireValueInList(['GBP Photo', 'IG Reel', 'IG Story', 'IG Post', 'YouTube'], true).build());
  [130, 100, 380, 380, 60].forEach(function (w, i) { log.setColumnWidth(i + 1, w); });
  log.getRange('E1').setNote('Tick when it\'s posted. Extra posts count too: add a row with the date and channel, then tick.');
  setupGoals_();
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'socialDigest') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('socialDigest').timeBased().atHour(CONFIG.DIGEST_HOUR).nearMinute(30).everyDays(1)
    .inTimezone(CONFIG.TIMEZONE).create();
}

function setupGoals_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName(GOALS_TAB) || ss.insertSheet(GOALS_TAB, 1);
  var old = {}; // keep jp's edited targets on a re-run
  if (sh.getLastRow() > 1) sh.getRange(2, 1, sh.getLastRow() - 1, 2).getValues().forEach(function (r) { if (r[0]) old[r[0]] = r[1]; });
  sh.clear();
  var head = ['Goal', 'Target', 'Per', 'Deadline', 'Now', 'Progress', 'Notes'];
  sh.getRange(1, 1, 1, head.length).setValues([head]).setFontWeight('bold').setBackground('#7D1E2A').setFontColor('#F5F2F0');
  var L = "'" + SOCIAL_TAB + "'!", wk = 'TODAY()-WEEKDAY(TODAY(),2)+1';
  var rows = [];
  REVIEW_GOALS.forEach(function (g) {
    rows.push(['Google reviews', g[0], 'Total', new Date(g[1] + 'T12:00:00'), "='" + REVIEWS_TAB + "'!B1", '',
      'Count updates itself when a review comes in.']);
  });
  WEEKLY_GOALS.forEach(function (g) {
    rows.push([g[0], g[2], 'Week', '', '=COUNTIFS(' + L + 'B2:B,"' + g[1] + '",' + L + 'E2:E,TRUE,' + L + 'A2:A,">="&' + wk + ')', '', 'Mon–Sun. Tick Done on the Social Log tab.']);
  });
  rows.push(['YouTube videos', '', 'Month', '', '=COUNTIFS(' + L + 'B2:B,"YouTube",' + L + 'E2:E,TRUE,' + L + 'A2:A,">="&EOMONTH(TODAY(),-1)+1)', '', 'Set a target when the channel is ready.']);
  rows.forEach(function (r, i) {
    var key = r[0] + (r[2] === 'Total' ? ' ' + r[1] : '');
    if (r[2] !== 'Total' && old.hasOwnProperty(r[0]) && old[r[0]] !== '') r[1] = old[r[0]];
    var row = i + 2;
    sh.getRange(row, 1, 1, 4).setValues([r.slice(0, 4)]);
    sh.getRange(row, 5).setFormula(r[4]);
    sh.getRange(row, 6).setFormula('=IF(OR(B' + row + '="",B' + row + '=0),"",MIN(E' + row + '/B' + row + ',1))');
    sh.getRange(row, 7).setValue(r[6]);
  });
  var n = rows.length;
  sh.getRange(2, 4, n, 1).setNumberFormat('mmm d, yyyy');
  sh.getRange(2, 6, n, 1).setNumberFormat('0%');
  sh.getRange(2, 2, n, 1).setBackground('#FFF6D5');
  sh.getRange(n + 3, 1).setValue('Add your own goals below. Yellow = edit anytime.').setFontColor('#888080').setFontStyle('italic');
  [230, 70, 70, 110, 70, 80, 320].forEach(function (w, i) { sh.setColumnWidth(i + 1, w); });
  sh.setFrozenRows(1);
  var prog = sh.getRange(2, 6, n, 1);
  sh.setConditionalFormatRules([
    SpreadsheetApp.newConditionalFormatRule().whenNumberGreaterThanOrEqualTo(1).setBackground('#D9EAD3').setRanges([prog]).build(),
    SpreadsheetApp.newConditionalFormatRule().whenNumberLessThan(0.5).setBackground('#F4C7C3').setRanges([prog]).build()
  ]);
}

/** Today's two tasks: [{channel, task, caption}]. */
function socialTasks_(now, towns, quote) {
  var day = Number(Utilities.formatDate(now, CONFIG.TIMEZONE, 'u')) - 1; // 0 = Mon
  var doy = Math.floor((now - new Date(now.getFullYear(), 0, 0)) / 864e5);
  var month = now.getMonth() + 1, winter = month >= 11 || month <= 3;
  var fill = function (s) {
    return s.replace('{book}', CONFIG.BOOKING_URL).replace('{town}', towns[0] || 'the Main Line')
      .replace('{towns}', towns.length ? towns.slice(0, 4).join(', ') : 'Wayne, Villanova and Malvern')
      .replace('{quote}', quote || 'Best detail I\'ve ever had.').replace('{car}', 'car');
  };
  var ig = [IG_PLAN[day]].map(function (ch, k) {
    var list = SOCIAL_IDEAS[ch];
    var w = winter && (doy + k) % 3 === 0 ? SOCIAL_IDEAS.winter.filter(function (x) { return x[0] === ch; })[0] : null;
    var pick = w ? [w[1], w[2]] : list[(doy + 3 * k) % list.length];
    return { channel: ch, task: pick[0], caption: fill(pick[1]) };
  });
  return [{ channel: 'GBP Photo', task: GBP_REMINDER, caption: '' }].concat(ig);
}

/** Daily "Social & Google Updates" email. Logs today's tasks on the Social Log tab first. */
function socialDigest() {
  var ss = SpreadsheetApp.getActiveSpreadsheet(), url = ss.getUrl(), now = new Date();
  var log = ss.getSheetByName(SOCIAL_TAB);
  if (!log) { setupSocial_(); log = ss.getSheetByName(SOCIAL_TAB); }
  // Towns from the last 7 days of service, for location-rich captions.
  var cs = getClientsSheet_(), cl = cs.getLastRow(), ci = function (h) { return CLIENT_HEADERS.indexOf(h); }, towns = [];
  if (cl >= 2) cs.getRange(2, 1, cl - 1, CLIENT_HEADERS.length).getValues().forEach(function (r) {
    var d = r[ci('Last Service')], t = String(r[ci('Town')] || '').trim();
    if (d instanceof Date && now - d < 7 * 864e5 && t && towns.indexOf(cap_(t.toLowerCase())) < 0) towns.push(cap_(t.toLowerCase()));
  });
  var tasks = socialTasks_(now, towns, '');
  var today = Utilities.formatDate(now, CONFIG.TIMEZONE, 'yyyy-MM-dd');
  var last = log.getLastRow(), existing = last >= 2 ? log.getRange(2, 1, last - 1, 2).getValues() : [];
  var rowFor = {};
  existing.forEach(function (r, i) {
    if (r[0] instanceof Date && Utilities.formatDate(r[0], CONFIG.TIMEZONE, 'yyyy-MM-dd') === today) rowFor[r[1]] = i + 2;
  });
  tasks.forEach(function (t) {
    if (rowFor[t.channel]) return;
    var r = log.getLastRow() + 1;
    log.getRange(r, 1, 1, 4).setValues([[now, t.channel, t.task, t.caption]]);
    log.getRange(r, 5).insertCheckboxes();
    rowFor[t.channel] = r;
  });

  // Weekly progress from the Goals tab.
  var goals = ss.getSheetByName(GOALS_TAB), prog = [];
  if (goals && goals.getLastRow() > 1) goals.getRange(2, 1, goals.getLastRow() - 1, 5).getValues().forEach(function (g) {
    if (g[2] === 'Week' && g[1] !== '' && g[1] > 0) prog.push({ goal: g[0], target: g[1], now: Number(g[4]) || 0 });
  });

  var F = 'font-family:Helvetica,Arial,sans-serif;';
  var btn = function (href, label, solid) {
    return '<a href="' + href + '" style="display:inline-block;' + (solid ? 'background:#7D1E2A;color:#F5F2F0;border:1px solid #7D1E2A;' : 'border:1px solid #C8C0BC;color:#1A0A0A;') +
      'padding:8px 14px;margin:8px 6px 0 0;text-decoration:none;font-size:13px;font-weight:bold;">' + label + '</a>';
  };
  var cellLink = function (r) { return url.replace(/\/edit.*$/, '') + '/edit#gid=' + log.getSheetId() + '&range=E' + r; };
  var label = { 'GBP Photo': 'GOOGLE BUSINESS PROFILE · PHOTO', 'IG Reel': 'INSTAGRAM · REEL IDEA', 'IG Story': 'INSTAGRAM · STORY IDEA' };
  var open = { 'GBP': ['https://business.google.com/', 'Open Google Business'], 'IG': ['https://www.instagram.com/', 'Open Instagram'] };
  var block = function (t) {
    var o = open[t.channel.split(' ')[0]];
    return '<tr><td style="padding:22px 0 4px;' + F + 'font-size:12px;letter-spacing:1px;color:#7D1E2A;font-weight:bold;border-bottom:2px solid #7D1E2A;">' + label[t.channel] + '</td></tr>' +
      '<tr><td style="padding:10px 0;' + F + 'font-size:15px;color:#1A0A0A;line-height:1.5;"><b>' + esc_(t.task) + '</b><br>' +
      (t.caption ? '<span style="color:#5C5050;font-size:13px;">Caption:</span><br><span style="font-style:italic;color:#1A0A0A;">' + esc_(t.caption) + '</span><br>' : '') +
      btn(o[0], o[1]) + btn(cellLink(rowFor[t.channel]), 'Mark done', true) + '</td></tr>';
  };
  var bar = function (p) {
    var pct = Math.min(1, p.now / p.target), done = p.now >= p.target;
    return '<tr><td style="padding:6px 0;' + F + 'font-size:13px;color:#1A0A0A;">' + esc_(p.goal) + ': <b>' + p.now + ' of ' + p.target + '</b>' + (done ? ' ✓' : '') +
      '<div style="background:#EDEAE8;height:6px;margin-top:3px;"><div style="background:' + (done ? '#3A7D44' : '#7D1E2A') + ';height:6px;width:' + Math.round(pct * 100) + '%;"></div></div></td></tr>';
  };
  var date = Utilities.formatDate(now, CONFIG.TIMEZONE, 'EEE, MMM d');
  var short = { 'GBP Photo': 'GBP photo', 'IG Reel': 'IG reel', 'IG Story': 'IG story' };
  var subject = 'Social & Google Updates – ' + date + ' · ' + tasks.map(function (t) { return short[t.channel]; }).join(' + ');
  var html = '<table width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;">' +
    '<tr><td style="' + F + 'font-size:18px;font-weight:bold;color:#1A0A0A;">Social &amp; Google &middot; ' + date + '</td></tr>' +
    '<tr><td style="' + F + 'font-size:13px;color:#5C5050;padding-top:4px;">Two quick posts keep your profile active and your name in front of the Main Line.</td></tr>' +
    tasks.map(block).join('') +
    (prog.length ? '<tr><td style="padding:22px 0 4px;' + F + 'font-size:12px;letter-spacing:1px;color:#1A0A0A;font-weight:bold;border-bottom:2px solid #1A0A0A;">THIS WEEK</td></tr>' + prog.map(bar).join('') : '') +
    '<tr><td style="padding-top:18px;">' + btn(url + '#gid=' + (goals || log).getSheetId(), 'Open Goals', true) + '</td></tr></table>';
  var text = tasks.map(function (t) { return label[t.channel] + '\n' + t.task + (t.caption ? '\nCaption: ' + t.caption : ''); }).join('\n\n') +
    '\n\n' + prog.map(function (p) { return p.goal + ': ' + p.now + ' of ' + p.target; }).join('\n') + '\n\n' + url;
  MailApp.sendEmail({
    to: CONFIG.ALERT_EMAILS || Session.getEffectiveUser().getEmail(),
    subject: subject, body: text, htmlBody: html, name: CONFIG.BUSINESS_NAME + ' Social'
  });
}

/* ───────────────────────── HELPERS ───────────────────────── */

// Counts calls per clock hour. Returns true once the count passes max.
function overLimit_(name, max) {
  var cache = CacheService.getScriptCache();
  var key = 'rate:' + name + ':' + Math.floor(Date.now() / 3600000);
  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var n = Number(cache.get(key) || 0) + 1;
    cache.put(key, String(n), 3900);
    return n > max;
  } finally {
    lock.releaseLock();
  }
}

// One heads-up email per hour when the lead cap is hit, never more.
function sendFloodWarning_() {
  var cache = CacheService.getScriptCache();
  var key = 'rate:warned:' + Math.floor(Date.now() / 3600000);
  if (cache.get(key)) return;
  cache.put(key, '1', 3900);
  try {
    MailApp.sendEmail({
      to: CONFIG.ALERT_EMAILS || Session.getEffectiveUser().getEmail(),
      subject: 'Website form: over ' + CONFIG.MAX_LEADS_PER_HOUR + ' leads this hour (possible spam)',
      body: 'The website form passed ' + CONFIG.MAX_LEADS_PER_HOUR + ' submissions this hour. ' +
        'New leads are still saved to the Sheet, but confirmation and alert emails are paused until the next hour.\n\n' +
        'Check the Leads tab. If it is junk, delete those rows. If it keeps happening, tell your web person.\n\n' +
        'Sheet: ' + SpreadsheetApp.getActiveSpreadsheet().getUrl(),
      name: 'Olympia Website'
    });
  } catch (err) {
    console.error('Flood warning failed', err);
  }
}

function getLeadsSheet_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(CONFIG.LEADS_TAB);
  if (!sheet) {
    sheet = ss.insertSheet(CONFIG.LEADS_TAB, 0);
    sheet.getRange(1, 1, 1, LEAD_HEADERS.length).setValues([LEAD_HEADERS]).setFontWeight('bold');
    sheet.setFrozenRows(1);
  }
  return sheet;
}

function getPhotoFolder_() {
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty('PHOTO_FOLDER_ID');
  if (id) {
    try { return DriveApp.getFolderById(id); } catch (e) { /* deleted, make a new one */ }
  }
  var folder = DriveApp.createFolder(CONFIG.PHOTO_FOLDER_NAME);
  props.setProperty('PHOTO_FOLDER_ID', folder.getId());
  return folder;
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function clean_(v, max) {
  var s = (v === undefined || v === null) ? '' : String(v).trim();
  return max ? s.slice(0, max) : s;
}

// Stops a value like "=IMPORTXML(...)" or "=HYPERLINK(...)" from running as a formula in the Sheet.
// The leading apostrophe makes Sheets store it as plain text. Also catches a formula hidden
// behind tabs, line breaks or the full-width ＝ sign.
function safeCell_(v) {
  return (typeof v === 'string' && /^[\s\u00a0]*[=+\-@\uff1d\uff0b\uff0d\uff20]/.test(v)) ? "'" + v : v;
}

var ALLOWED_PHOTO_TYPES = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/heic', 'image/heif', 'image/gif'];

// Magic bytes: JPEG, PNG, GIF, WebP (RIFF....WEBP), HEIC/HEIF (....ftyp).
function looksLikeImage_(b) {
  if (!b || b.length < 12) return false;
  var u = function (i) { return b[i] & 0xff; };
  var asc = function (i, n) { var s = ''; for (var k = 0; k < n; k++) s += String.fromCharCode(u(i + k)); return s; };
  if (u(0) === 0xff && u(1) === 0xd8 && u(2) === 0xff) return true;
  if (u(0) === 0x89 && asc(1, 3) === 'PNG') return true;
  if (asc(0, 4) === 'GIF8') return true;
  if (asc(0, 4) === 'RIFF' && asc(8, 4) === 'WEBP') return true;
  if (asc(4, 4) === 'ftyp') return true;
  return false;
}

function cleanName_(v) {
  return clean_(v).replace(/[^\p{L}\p{M} '\u2019\-]/gu, '').replace(/\s+/g, ' ').trim().slice(0, 60);
}

function cleanPhotoLinks_(v) {
  return clean_(v, 3000).split(/[\s,]+/).filter(function (u) {
    return /^https:\/\/drive\.google\.com\/[A-Za-z0-9_\-\/?=&.]+$/.test(u);
  }).slice(0, 5).join(', ');
}

function formatPhone_(p) {
  var d = p.replace(/\D/g, '');
  if (d.length === 11 && d.charAt(0) === '1') d = d.slice(1);
  return d.length === 10 ? '(' + d.slice(0, 3) + ') ' + d.slice(3, 6) + '-' + d.slice(6) : p;
}

function firstName_(name) {
  var f = clean_(name).split(/\s+/)[0] || '';
  return f ? f.charAt(0).toUpperCase() + f.slice(1) : '';
}

// "Mrs Blackwell" -> "Mrs Blackwell", "jane doe" -> "Jane", "" -> "there"
function greetName_(name) {
  var parts = clean_(name).split(/\s+/).filter(String);
  if (!parts.length) return 'there';
  if (/^(mr|mrs|ms|miss|dr)\.?$/i.test(parts[0]) && parts[1]) return cap_(parts[0].toLowerCase()) + ' ' + cap_(parts[parts.length - 1]);
  return firstName_(name);
}

function truncate_(s, n) {
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}

function esc_(s) {
  return String(s === undefined || s === null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function linkify_(s) {
  return String(s).split(/[\s,]+/).filter(Boolean).map(function (u, i) {
    return /^https:\/\//.test(u) ? '<a href="' + esc_(u) + '">Photo ' + (i + 1) + '</a>' : esc_(u);
  }).join(' · ');
}

// Olympia logo, 128px JPEG, embedded in the email so it shows without any image hosting.
var LOGO_JPG_BASE64 = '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';
