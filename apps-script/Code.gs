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
  DIGEST_HOUR: 8   // daily "leads needing attention" email, local time
};

// Column order of the Leads tab. Add new columns at the END only.
// "Lead ID", "Email" and "Phone" are the keys a future Clients tab will match on.
var LEAD_HEADERS = [
  'Received', 'Source', 'Status', 'Name', 'Email', 'Phone', 'Vehicle',
  'What They Need', 'Already Tried', 'Why Now', 'Photos', 'Promo Code',
  'SMS Consent', 'Page', 'Customer Email', 'Lead ID', 'Notes',
  'Contacted On', 'Follow-up Date'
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
    'Follow-up Date': ''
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
    rule('=AND(' + S + '="New",' + R + '<>"",NOW()-' + R + '>1)', '#F4C7C3'),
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
    SpreadsheetApp.newConditionalFormatRule().whenFormulaSatisfied('=AND($A2="New",$B2<>"",NOW()-$B2>1)').setBackground('#F4C7C3').setRanges([openAll]).build(),
    SpreadsheetApp.newConditionalFormatRule().whenFormulaSatisfied('=AND($I2<>"",$I2<=TODAY())').setBackground('#FCE8B2').setRanges([openAll]).build()
  ]);
  var prot = open.protect().setDescription('Auto-filled from Leads');
  prot.setWarningOnly(true);

  installDigestTrigger_();
  console.log('Tracker ready.');
}

/** Simple trigger: stamps "Contacted On" the first time a lead's Status moves off New. */
function onEdit(e) {
  try {
    var sheet = e.range.getSheet();
    if (sheet.getName() !== CONFIG.LEADS_TAB || e.range.getRow() < 2) return;
    var statusCol = LEAD_HEADERS.indexOf('Status') + 1;
    var contactedCol = LEAD_HEADERS.indexOf('Contacted On') + 1;
    if (e.range.getColumn() > statusCol || e.range.getLastColumn() < statusCol) return;
    for (var r = e.range.getRow(); r <= e.range.getLastRow(); r++) {
      var status = sheet.getRange(r, statusCol).getValue();
      var stamp = sheet.getRange(r, contactedCol);
      if (status && status !== 'New' && status !== 'Lost' && !stamp.getValue()) stamp.setValue(new Date());
    }
  } catch (err) {
    console.error('onEdit', err);
  }
}

/** Daily email listing leads that need attention. Sends nothing when all clear. */
function dailyDigest() {
  var sheet = getLeadsSheet_();
  var last = sheet.getLastRow();
  if (last < 2) return;
  var data = sheet.getRange(2, 1, last - 1, LEAD_HEADERS.length).getValues();
  var i = function (h) { return LEAD_HEADERS.indexOf(h); };
  var today = new Date(); today.setHours(23, 59, 59, 999);
  var fresh = [], due = [];
  data.forEach(function (r) {
    if (!r[i('Received')]) return;
    var status = r[i('Status')], fu = r[i('Follow-up Date')];
    if (status === 'Booked' || status === 'Lost') return;
    if (status === 'New') fresh.push(r);
    else if (fu instanceof Date && fu <= today) due.push(r);
  });
  if (!fresh.length && !due.length) return;

  var url = SpreadsheetApp.getActiveSpreadsheet().getUrl();
  var line = function (r, why) {
    var tel = String(r[i('Phone')]).replace(/\D/g, '');
    return '<tr><td style="padding:10px 0;border-bottom:1px solid #D6D0CE;font-family:Helvetica,Arial,sans-serif;font-size:14px;color:#1A0A0A;line-height:1.5;">' +
      '<b>' + esc_(r[i('Name')] || '(no name)') + '</b> &middot; ' + esc_(r[i('Source')]) + '<br>' +
      '<a href="tel:+1' + tel.slice(-10) + '" style="color:#7D1E2A;">' + esc_(r[i('Phone')]) + '</a> &middot; ' +
      '<a href="mailto:' + esc_(r[i('Email')]) + '" style="color:#7D1E2A;">' + esc_(r[i('Email')]) + '</a><br>' +
      '<span style="color:#5C5050;">' + why + '</span></td></tr>';
  };
  var fmt = function (d) { return Utilities.formatDate(d, CONFIG.TIMEZONE, 'MMM d'); };
  var rows = '';
  if (fresh.length) {
    rows += '<tr><td style="padding:16px 0 4px;font-family:Helvetica,Arial,sans-serif;font-size:12px;letter-spacing:1px;color:#7D1E2A;font-weight:bold;">NOT CONTACTED YET (' + fresh.length + ')</td></tr>';
    rows += fresh.map(function (r) {
      var days = Math.floor((new Date() - r[i('Received')]) / 864e5);
      return line(r, 'In since ' + fmt(r[i('Received')]) + (days >= 1 ? ' (' + days + ' day' + (days > 1 ? 's' : '') + ')' : ' (today)'));
    }).join('');
  }
  if (due.length) {
    rows += '<tr><td style="padding:16px 0 4px;font-family:Helvetica,Arial,sans-serif;font-size:12px;letter-spacing:1px;color:#7D1E2A;font-weight:bold;">FOLLOW-UP DUE (' + due.length + ')</td></tr>';
    rows += due.map(function (r) { return line(r, r[i('Status')] + ' &middot; follow-up ' + fmt(r[i('Follow-up Date')]) + (r[i('Notes')] ? ' &middot; ' + esc_(truncate_(r[i('Notes')], 120)) : '')); }).join('');
  }
  var html = '<table width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;">' +
    '<tr><td style="font-family:Helvetica,Arial,sans-serif;font-size:18px;font-weight:bold;color:#1A0A0A;padding-bottom:4px;">' +
    (fresh.length + due.length) + ' lead' + (fresh.length + due.length > 1 ? 's' : '') + ' need attention</td></tr>' + rows +
    '<tr><td style="padding-top:18px;"><a href="' + url + '" style="display:inline-block;background:#7D1E2A;color:#F5F2F0;padding:12px 22px;text-decoration:none;font-family:Helvetica,Arial,sans-serif;font-weight:bold;font-size:14px;">Open Leads Sheet</a></td></tr></table>';
  var text = [].concat(
    fresh.map(function (r) { return 'NEW: ' + r[i('Name')] + ' ' + r[i('Phone')] + ' ' + r[i('Email')]; }),
    due.map(function (r) { return 'FOLLOW-UP: ' + r[i('Name')] + ' ' + r[i('Phone')] + ' ' + r[i('Email')]; })
  ).join('\n') + '\n\n' + url;
  MailApp.sendEmail({
    to: CONFIG.ALERT_EMAILS || Session.getEffectiveUser().getEmail(),
    subject: (fresh.length + due.length) + ' lead' + (fresh.length + due.length > 1 ? 's' : '') + ' need attention: ' +
      fresh.length + ' new, ' + due.length + ' follow-up',
    body: text, htmlBody: html, name: CONFIG.BUSINESS_NAME + ' Leads'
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

// Olympia logo, 128px JPEG, embedded in the email so it shows without any image hosting.
var LOGO_JPG_BASE64 = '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';
