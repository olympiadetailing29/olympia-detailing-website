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
  LOGO_URL: 'https://olympiadetailing.com/images/olympia-logo-email.png',
  PROMO_CODE: 'MAINLINE10',
  LEADS_TAB: 'Leads',
  PHOTO_FOLDER_NAME: 'Olympia Detailing - Lead Photos',
  TIMEZONE: 'America/New_York',
  // Customer emails come from (or reply to) this address. If the script runs under a
  // different account, this must be a verified Gmail "Send mail as" alias to show as the sender.
  FROM_EMAIL: 'support@olympiadetailing.com',
  // New-lead alerts go here. Leave blank to use the account that owns this script.
  // Several inboxes: 'a@x.com,b@y.com'
  ALERT_EMAILS: 'support@olympiadetailing.com'
};

// Column order of the Leads tab. Add new columns at the END only.
// "Lead ID", "Email" and "Phone" are the keys a future Clients tab will match on.
var LEAD_HEADERS = [
  'Received', 'Source', 'Status', 'Name', 'Email', 'Phone', 'Vehicle',
  'What They Need', 'Already Tried', 'Why Now', 'Photos', 'Promo Code',
  'SMS Consent', 'Page', 'Customer Email', 'Lead ID', 'Notes'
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
    name: clean_(d.name, 100),
    email: clean_(d.email, 200).toLowerCase(),
    phone: formatPhone_(clean_(d.phone, 40)),
    vehicle: clean_(d.vehicle, 200),
    message: clean_(d.message, 4000),
    tried: clean_(d.tried, 2000),
    why: clean_(d.why, 2000),
    photos: clean_(d.photos, 3000),
    smsConsent: d.smsConsent === true ? 'Yes' : (d.smsConsent === false ? 'No' : ''),
    page: clean_(d.page, 100),
    pageUrl: clean_(d.pageUrl, 300)
  };

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(lead.email)) return { ok: false, error: 'Please enter a valid email address.' };
  if (lead.phone.replace(/\D/g, '').length < 10) return { ok: false, error: 'Please enter a valid phone number.' };
  if (source === 'contact' && (!lead.name || !lead.message)) return { ok: false, error: 'Please fill in the required fields.' };

  // Same person, same form, within 10 minutes = double tap. Don't log or email twice.
  var cache = CacheService.getScriptCache();
  var dupKey = 'lead:' + source + ':' + lead.email;
  if (cache.get(dupKey)) return { ok: true, duplicate: true };

  lead.id = 'L' + Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'yyMMdd-HHmmss') + '-' + Math.floor(Math.random() * 900 + 100);
  lead.promo = SOURCES[source].offer ? CONFIG.PROMO_CODE : '';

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
    'Notes': ''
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
  var type = clean_(d.type, 50) || 'image/jpeg';
  if (!/^image\//.test(type)) return { ok: false, error: 'Images only' };
  if (!d.data || d.data.length > 14000000) return { ok: false, error: 'Photo is too large' };

  var bytes = Utilities.base64Decode(d.data);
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

// Sends from FROM_EMAIL when the script runs as that account or it is a verified alias;
// otherwise sends from the script owner's address with replies going to FROM_EMAIL.
function sendAsBusiness_(to, subject, text, html) {
  var me = Session.getEffectiveUser().getEmail().toLowerCase();
  var from = CONFIG.FROM_EMAIL.toLowerCase();
  if (me !== from && GmailApp.getAliases().map(function (a) { return a.toLowerCase(); }).indexOf(from) !== -1) {
    GmailApp.sendEmail(to, subject, text, { htmlBody: html, name: CONFIG.BUSINESS_NAME, from: CONFIG.FROM_EMAIL, replyTo: CONFIG.FROM_EMAIL });
    return;
  }
  MailApp.sendEmail({ to: to, subject: subject, body: text, htmlBody: html, name: CONFIG.BUSINESS_NAME, replyTo: CONFIG.FROM_EMAIL });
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
    '<a href="sms:' + digits + '" style="display:inline-block;background:#1A0A0A;color:#F5F2F0;padding:10px 16px;text-decoration:none;font-weight:bold;margin:0 6px 6px 0;">Text</a>' +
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

var F_HEAD = "font-family:'Barlow Condensed',Impact,'Arial Narrow',Arial,sans-serif;";
var F_BODY = "font-family:'Barlow',Arial,sans-serif;";

function shell_(preheader, inner) {
  return '<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<link href="https://fonts.googleapis.com/css2?family=Barlow:wght@400;500&family=Barlow+Condensed:wght@700;900&display=swap" rel="stylesheet"></head>' +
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
    '<td><img src="' + CONFIG.LOGO_URL + '" alt="Olympia Detailing" width="64" height="64" style="display:block;width:64px;height:64px;border-radius:4px;"></td>' +
    '<td align="right" valign="middle" style="' + F_HEAD + 'font-size:11px;font-weight:700;letter-spacing:0.14em;color:#888080;text-transform:uppercase;">Wayne, PA · Main Line</td>' +
    '</tr></table></td></tr>';
}

function heroRow_(eyebrow, headlineHtml, subhead) {
  return '<tr><td style="background:#1A0A0A;padding:36px 24px 32px;">' +
    '<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin-bottom:16px;"><tr>' +
    '<td style="width:28px;height:1px;line-height:1px;font-size:0;background:#7D1E2A;">&nbsp;</td>' +
    '<td style="padding-left:10px;' + F_HEAD + 'font-size:11px;font-weight:700;letter-spacing:0.18em;color:#888080;text-transform:uppercase;">' + esc_(eyebrow) + '</td>' +
    '</tr></table>' +
    '<div style="' + F_HEAD + 'font-size:42px;font-weight:900;line-height:0.95;text-transform:uppercase;color:#F5F2F0;">' + headlineHtml + '</div>' +
    '<p style="' + F_BODY + 'font-size:16px;color:#B0A8A4;line-height:1.6;margin:18px 0 0;">' + esc_(subhead) + '</p>' +
    '</td></tr>';
}

function ctaButtons_() {
  return '<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 12px;"><tr>' +
    '<td style="background:#7D1E2A;"><a href="' + CONFIG.BOOKING_URL + '" style="display:inline-block;padding:16px 32px;' + F_HEAD + 'font-size:15px;font-weight:700;letter-spacing:0.14em;text-transform:uppercase;color:#F5F2F0;text-decoration:none;">Book Your Detail →</a></td>' +
    '</tr></table>' +
    '<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 8px;"><tr>' +
    '<td style="border:1px solid #C8C0BC;"><a href="tel:' + CONFIG.PHONE_TEL + '" style="display:inline-block;padding:15px 32px;' + F_HEAD + 'font-size:15px;font-weight:700;letter-spacing:0.14em;text-transform:uppercase;color:#1A0A0A;text-decoration:none;">Call ' + CONFIG.PHONE_DISPLAY + '</a></td>' +
    '</tr></table>';
}

function offerEmailHtml_(first) {
  var inner =
    heroRow_('Welcome to Olympia Detailing',
      'Your 10% off<br><span style="color:#7D1E2A;">is locked in.</span>',
      (first ? first + ', your' : 'Your') + ' code is ready. Use it on your first detail or ceramic coating.') +
    '<tr><td style="background:#7D1E2A;padding:22px 24px;" align="center">' +
    '<div style="' + F_HEAD + 'font-size:12px;font-weight:700;letter-spacing:0.18em;text-transform:uppercase;color:#F0C4C8;margin-bottom:10px;">Your code · 10% off</div>' +
    '<div style="display:inline-block;background:#F5F2F0;padding:10px 26px;' + F_HEAD + 'font-size:30px;font-weight:900;letter-spacing:0.12em;color:#7D1E2A;">' + CONFIG.PROMO_CODE + '</div>' +
    '</td></tr>' +
    '<tr><td style="background:#F5F2F0;padding:30px 24px 24px;">' +
    '<p style="' + F_BODY + 'font-size:16px;color:#1A0A0A;line-height:1.65;margin:0 0 16px;">We come to your driveway or office anywhere on the Main Line. Enter <strong>' + CONFIG.PROMO_CODE + '</strong> when you book online, or mention it when you call.</p>' +
    '<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin:0 0 24px;"><tr>' +
    '<td style="border-left:3px solid #7D1E2A;padding:12px 16px;background:#EDEAE8;">' +
    '<div style="' + F_HEAD + 'font-size:11px;font-weight:700;letter-spacing:0.14em;text-transform:uppercase;color:#7D1E2A;margin-bottom:4px;">Winter paint protection</div>' +
    '<p style="' + F_BODY + 'font-size:14px;color:#3A2A2A;line-height:1.6;margin:0;">Road salt is corrosive. It etches clear coat and rusts what\'s underneath. Our Performance Detail seals your paint with a 6-month ceramic sealant that keeps salt from bonding.</p>' +
    '</td></tr></table>' +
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
      '<div style="' + F_HEAD + 'font-size:11px;font-weight:700;letter-spacing:0.14em;text-transform:uppercase;color:#888080;margin-bottom:6px;">Your request</div>' +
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
    '<div style="' + F_HEAD + 'font-size:16px;font-weight:700;text-transform:uppercase;color:#1A0A0A;letter-spacing:0.06em;">The Olympia Detailing Team</div>' +
    '<div style="' + F_BODY + 'font-size:12px;color:#888080;margin-top:2px;">' + CONFIG.PHONE_DISPLAY + ' · <a href="' + CONFIG.SITE_URL + '" style="color:#888080;text-decoration:none;">olympiadetailing.com</a></div>' +
    '<div style="' + F_BODY + 'font-size:12px;color:#888080;margin-top:1px;">Wayne, PA · Serving the Main Line &amp; Greater Philadelphia</div>' +
    '</td><td align="right" valign="middle" width="52">' +
    '<img src="' + CONFIG.LOGO_URL + '" alt="" width="44" height="44" style="display:block;width:44px;height:44px;border-radius:3px;">' +
    '</td></tr></table></td></tr>';
}

function footerRow_() {
  return '<tr><td style="background:#1A0A0A;padding:18px 24px;">' +
    '<p style="' + F_BODY + 'font-size:11px;color:#888080;margin:0;line-height:1.6;">You\'re receiving this because you contacted Olympia Detailing at olympiadetailing.com. Reply to this email to reach our team.</p>' +
    '<p style="' + F_HEAD + 'font-size:11px;font-weight:700;letter-spacing:0.12em;text-transform:uppercase;color:#5C5050;margin:8px 0 0;">Mobile · Main Line · Philly</p>' +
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
  console.log(JSON.stringify(handleLead_({ source: 'popup', name: 'Test Popup', email: me, phone: '6105550100', page: 'TEST' })));
  CacheService.getScriptCache().remove('lead:contact:' + me);
  console.log(JSON.stringify(handleLead_({
    source: 'contact', name: 'Test Contact', email: me, phone: '6105550100',
    vehicle: '2023 Porsche Cayenne GTS', message: 'Swirl marks on the hood. Want ceramic before winter.', page: 'TEST'
  })));
}

/* ───────────────────────── HELPERS ───────────────────────── */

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

// Stops a value like "=HYPERLINK(...)" from running as a formula in the Sheet.
function safeCell_(v) {
  return (typeof v === 'string' && /^[=+\-@]/.test(v)) ? "'" + v : v;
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
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function linkify_(s) {
  return String(s).split(/[\s,]+/).filter(Boolean).map(function (u, i) {
    return /^https:\/\//.test(u) ? '<a href="' + esc_(u) + '">Photo ' + (i + 1) + '</a>' : esc_(u);
  }).join(' · ');
}
