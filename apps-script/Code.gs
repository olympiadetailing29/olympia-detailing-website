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
  'Consent Time', 'Consent Page', 'Consent Wording'
];
var STATUS_OPTIONS = ['New', 'Contacted', 'Quoted', 'Booked', 'Lost'];

var SOURCES = {
  popup:   { label: 'Popup (10% off)',     offer: true  },
  signup:  { label: 'Sign-up page (10% off)', offer: true },
  contact: { label: 'Contact form',        offer: false }
};

/* ───────────────────────── WEB APP ENTRY POINTS ───────────────────────── */

function doGet() {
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
    var heldRow = appendLead_(lead);
    cache.put(dupKey, '1', 600);
    getLeadsSheet_().getRange(heldRow, LEAD_HEADERS.indexOf('Customer Email') + 1).setValue('Held: hourly limit hit (possible spam)');
    sendFloodWarning_();
    return { ok: true };
  }

  var row = appendLead_(lead);
  cache.put(dupKey, '1', 600);

  // Customer confirmation
  var status = 'Sent';
  try {
    sendCustomerEmail_(lead);
  } catch (err) {
    console.error('Customer email failed', err);
    status = 'Failed: ' + String(err.message || err).slice(0, 120);
  }
  getLeadsSheet_().getRange(row, LEAD_HEADERS.indexOf('Customer Email') + 1).setValue(status);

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
    return sheet.getLastRow();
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
