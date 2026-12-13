/**
 * TIC-AI ₹99 workshop — Google Sheet + payment checks + buyer messaging.
 *
 * Paste this into the Apps Script editor (Sheet → Extensions → Apps Script, or
 * script.google.com). Steps: SETUP-PAYMENTS.md
 *
 * Tabs it manages in the "SNTG Workshop Registrations" sheet:
 *  - Leads     every landing-page form submit (name, WhatsApp, email, business)
 *  - Payments  every ₹99 payment CONFIRMED BY RAZORPAY + when each message was sent
 *  - Settings  workshop date, webinar link, community link, feedback link, ON/OFF switch
 *
 * Messages to each paid buyer (email always; WhatsApp once Meta Cloud API is set up):
 *  1. Welcome     as soon as Razorpay confirms the payment (registration confirmed)
 *  2. Reminder    the evening before (16 h before start)
 *  3. Webinar link 1 hour before start  (needs "Webinar link" filled in Settings)
 *  4. Thank-you   30 min after the workshop ends (WORKSHOP_HOURS)
 * A timer runs every minute: it picks up new Razorpay payments straight away (and unlocks
 * the website / sends the welcome at once); the other due messages go every 5 minutes. Each send is stamped in the
 * buyer's row; clear that cell to send that message again.
 *
 * Script properties (Project Settings → Script properties) — secrets never go in this file:
 *   RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET      REQUIRED: confirm payments with Razorpay
 *   WA_TOKEN, WA_PHONE_NUMBER_ID              Meta WhatsApp Cloud API (turns WhatsApp on)
 *   WA_TEMPLATE_LANG                          optional, template language code (default "en")
 */

// The "SNTG Workshop Registrations" sheet in subns24@gmail.com's Google Drive.
const SHEET_ID = '1CpZI9srdFq_H44pJv5SK3QQb0XymaVMFGnKNnRvvlUg';

const OWNER_EMAIL   = 'subns24@gmail.com';
const AMOUNT_PAISE  = 9900;    // ₹99 — the workshop price (revised from ₹199 on 14 Nov 2026)
const OLD_AMOUNT_PAISE = 19900; // ₹199 — the earlier price; still counted, so earlier buyers stay registered
const TEST_AMOUNT_PAISE = 100; // ₹1 — also accepted while the Settings "Testing" switch is ON
const COURSE_TEST_AMOUNT_PAISE = 200; // ₹2 — while Testing is ON, set the ₹4999 page to ₹2 for tests
const COURSE_AMOUNT_PAISE = 499900;   // ₹4999 — academy + full course access
// The ₹4999 course is paid on https://rzp.io/rzp/rA9h7TtB (Razorpay page pl_TwpcUqNiVEwwCH) and
// the ₹99 workshop on https://rzp.io/rzp/fp4Jd12. Razorpay does not record which page a payment
// came from, so the amount decides: ₹4999 = course (₹2 while Testing is ON — set the ₹4999 page to
// ₹2 for tests, the ₹99 page to ₹1). To treat any other payment as a course payment, add
// COURSE_PAGE_MARK to its "Recorded via" cell and clear its "Website access sent" cell.
const COURSE_PAGE_MARK = '₹4999 course page';

/** Payments the script records: ₹99 workshop (₹199 before the price change) (₹1 while testing) and ₹4999 course (₹2 while testing). */
function isRecordedAmount_(paise) {
  return paise === COURSE_AMOUNT_PAISE || isCourseTestAmount_(paise) || isWorkshopAmount_(paise);
}

/** ₹2 while testing: always a test of the ₹4999 course page. */
function isCourseTestAmount_(paise) {
  if (paise !== COURSE_TEST_AMOUNT_PAISE) return false;
  try { return String(settings_().testing).trim().toUpperCase() === 'ON'; } catch (e) { return false; }
}

/** ₹99 (or the earlier ₹199), or ₹1 while testing. */
function isWorkshopAmount_(paise) {
  if (paise === AMOUNT_PAISE || paise === OLD_AMOUNT_PAISE) return true;
  if (paise !== TEST_AMOUNT_PAISE) return false;
  try { return String(settings_().testing).trim().toUpperCase() === 'ON'; } catch (e) { return false; }
}
const WORKSHOP_NAME = 'TIC-AI Live AI Workshop (Telugu)';
const SENDER_NAME   = 'TIC-AI Workshop';
const WORKSHOP_HOURS = 3;   // 10 AM – 1 PM

const LEADS_SHEET    = 'Leads';
const PAYMENTS_SHEET = 'Payments';
const SETTINGS_SHEET = 'Settings';
const LEAD_HEADERS    = ['Submitted at', 'Name', 'WhatsApp', 'Email', 'Business', 'Language', 'Page'];
const PAYMENT_HEADERS = ['Paid at', 'Payment ID', 'Amount (₹)', 'Name', 'Email', 'WhatsApp / Phone',
                         'Method', 'Status', 'Recorded via', 'Razorpay notes',
                         'Welcome sent', 'Reminder sent', 'Webinar link sent', 'Thank-you sent',
                         'Website access sent'];
const COL = { name: 4, email: 5, phone: 6, status: 8, access: 15 };   // 1-based columns in Payments

// Free website access email: sent to every buyer right after the welcome email.
const ACADEMY_URL = 'https://tic-ai-academy.vercel.app/';
const ACADEMY_TEMP_PASSWORD = 'ticai2026';
// "Install the app" page: adds the website to the phone's home screen like an app.
const ACADEMY_APP_URL = ACADEMY_URL + 'app';
// Website logins live in this Supabase project. Each new paid student gets an account with the
// password above. Needs Script property SUPABASE_SERVICE_KEY (the project's secret
// service_role key — never put it in the code or a chat).
const SUPABASE_URL = 'https://xexcztrlcnqptlhjxqjg.supabase.co';

// Settings tab: label → default value. Edit the values in the sheet, not here.
const SETTINGS = {
  date:      ['Workshop date & time (IST, yyyy-mm-dd hh:mm)', '2026-12-19 10:00'],
  // Batch: only payments made on/after this time belong to the current workshop. Earlier buyers
  // stay in the sheet but get no emails for this batch, can pay again, and leave the Paid ₹99 tab.
  // For the next batch, set it to the end of the previous workshop.
  batch:     ['Current batch: count ₹99 payments from (IST, yyyy-mm-dd hh:mm)', '2026-11-22 12:00'],
  // Earlier ₹99 buyers who missed their workshop: their payment IDs here move them into this batch
  // (they get this batch's emails and show in the Paid ₹99 tab).
  carry:     ['Also include these earlier ₹99 payments in this batch (payment IDs, comma-separated)', ''],
  live:      ['Webinar link', ''],
  community: ['WhatsApp community link', 'https://chat.whatsapp.com/FsCY5ezgD1PEV1FeJdSlE4'],
  // ₹4999 TICAI Mastermind buyers get this one (announcements community), not the ₹99 one.
  mastermind: ['TICAI Mastermind WhatsApp announcements community link', 'https://chat.whatsapp.com/D7CNUrV3OdDBqUcjCFlVT8'],
  feedback:  ['Feedback / bonus link', ''],
  ownerWa:   ['Your WhatsApp number (for test messages)', ''],
  enabled:   ['Send messages to buyers (ON / OFF)', 'ON'],
  testing:   ['Testing: email every payment, even repeats by the same person (ON / OFF)', 'ON']
  // While Testing is ON, each NEW payment also gets the reminder, live-link and thank-you emails
  // immediately, and subns24@gmail.com gets a copy (BCC) of every buyer email.
};

const HOUR = 3600 * 1000, MIN = 60 * 1000;
// Each stage: Payments column it stamps, and when it is due relative to the workshop start.
const STAGES = [
  { key: 'welcome',  col: 11, due: (now, start) => true },
  { key: 'access',   col: 15, due: (now, start) => true },   // free website access + login
  { key: 'reminder', col: 12, due: (now, start) => now >= start - 16 * HOUR && now < start - 70 * MIN },
  { key: 'live',     col: 13, due: (now, start) => now >= start - 60 * MIN && now < start + WORKSHOP_HOURS * HOUR },
  { key: 'thanks',   col: 14, due: (now, start) => now >= start + (WORKSHOP_HOURS + 0.5) * HOUR && now < start + 72 * HOUR }
];

/* ================= web app entry points ================= */

function doGet(e) {
  const q = (e && e.parameter) || {};
  if (q.action === 'check') {
    let out = { registered: false };
    try { out = checkRegistered_(q.email, q.phone); } catch (err) { console.error(err); }
    return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
  }
  return ContentService.createTextOutput('TIC-AI sheet endpoint is running.');
}

/**
 * Landing form asks: has this email or phone already paid? Only answers "yes" when the
 * Testing switch is OFF (live). On "yes", re-sends the WhatsApp Community (welcome) and the
 * webinar-link emails to the email we have on file — never to whatever was typed — at most
 * once every 6 hours per person. Only a yes/no goes back to the page.
 */
function checkRegistered_(email, phone) {
  const s = settings_();
  if (String(s.testing).trim().toUpperCase() === 'ON') return { registered: false };
  const e = String(email || '').trim().toLowerCase().slice(0, 200);
  const ph = String(phone || '').replace(/\D/g, '').slice(-10);
  if (!e && ph.length < 10) return { registered: false };

  const sh = ss_().getSheetByName(PAYMENTS_SHEET);
  if (!sh || sh.getLastRow() < 2) return { registered: false };
  const rows = sh.getRange(2, 1, sh.getLastRow() - 1, PAYMENT_HEADERS.length).getValues();
  const bs = batchStart_(s);
  const match = rows.filter(r => String(r[COL.status - 1]).trim().toLowerCase() === 'captured' &&
      planForRow_(r) !== 'course' && inBatch_(r, bs) && (
      (e && String(r[COL.email - 1]).trim().toLowerCase() === e) ||
      (ph.length === 10 && String(r[COL.phone - 1]).replace(/\D/g, '').slice(-10) === ph)))
    .sort((a, b) => (isDate_(b[0]) ? b[0].getTime() : 0) - (isDate_(a[0]) ? a[0].getTime() : 0))[0];
  if (!match) return { registered: false };

  const buyer = { name: String(match[COL.name - 1] || ''), email: String(match[COL.email - 1] || '').trim(),
                  phone: String(match[COL.phone - 1] || '') };
  const key = 'RESENT_' + (buyer.email.toLowerCase() || String(buyer.phone).replace(/\D/g, '').slice(-10));
  const props = PropertiesService.getScriptProperties();
  const last = Number(props.getProperty(key) || 0);
  let resent = false;
  if (buyer.email && Date.now() - last > 6 * HOUR && MailApp.getRemainingDailyQuota() >= 1) {
    props.setProperty(key, String(Date.now()));
    try { MailApp.sendEmail(alreadyRegisteredEmail_(buyer, match, s)); } catch (err) { console.error(err); }
    resent = true;
  }
  return { registered: true, resent: resent };
}

/**
 * One email for someone who tries to register again (Testing OFF): you're already registered,
 * the payment we already have, the workshop time, the webinar link (or when it comes), the WhatsApp
 * community and the website login.
 */
function alreadyRegisteredEmail_(buyer, row, s) {
  const start = workshopStart_(s);
  const name = String(buyer.name || '').trim();
  const day = Number(Utilities.formatDate(start, 'Asia/Kolkata', 'd'));
  const suffix = (day % 100 >= 11 && day % 100 <= 13) ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[day % 10] || 'th');
  const when = Utilities.formatDate(start, 'Asia/Kolkata', 'EEEE') + ', ' + day + suffix + ' ' +
               Utilities.formatDate(start, 'Asia/Kolkata', 'MMMM yyyy') + ' at ' +
               Utilities.formatDate(start, 'Asia/Kolkata', 'h:mm a') + ' IST';
  const paidAt = isDate_(row[0]) ? Utilities.formatDate(row[0], 'Asia/Kolkata', "d MMM yyyy, h:mm a") + ' IST' : '';
  const btn = (url, label, color) => '<p style="margin:18px 0"><a href="' + escape_(url) +
    '" style="background:' + color + ';color:#fff;text-decoration:none;font-weight:700;padding:12px 22px;border-radius:10px;display:inline-block">' +
    label + '</a></p>';
  const webinar = s.live
    ? '<p><b>Your webinar link:</b></p>' + btn(s.live, 'Join the webinar', '#004AAD') +
      '<p style="color:#47576B;font-size:13px">' + escape_(s.live) + '</p>'
    : '<p>Webinar link మీకు <b>' +
      escape_(Utilities.formatDate(new Date(start.getTime() - HOUR), 'Asia/Kolkata', "d MMMM, h:mm a")) +
      ' IST</b> కి (workshop కి 1 గంట ముందు) email లో వస్తుంది.<br>The webinar link will be emailed to you on <b>' +
      escape_(Utilities.formatDate(new Date(start.getTime() - HOUR), 'Asia/Kolkata', "EEEE, d MMMM yyyy 'at' h:mm a")) +
      ' IST</b>, one hour before we start.</p>';
  const login = ACADEMY_URL + 'login?email=' + encodeURIComponent(String(buyer.email || '').trim()) +
                '#pw=' + encodeURIComponent(ACADEMY_TEMP_PASSWORD);
  const first = name.split(/\s+/)[0];
  const html =
    (name ? '<p>నమస్కారం ' + escape_(name) + ' గారు 🙏<br>Hi ' + escape_(first) + ',</p>' : '<p>నమస్కారం 🙏<br>Hi there,</p>') +
    '<p>Good news: you\'re <b>already registered</b>, so there\'s no need to pay again.<br>' +
    'మీరు ఇప్పటికే register అయ్యారు. మళ్ళీ pay చేయాల్సిన అవసరం లేదు.</p>' +
    '<div style="border:1px solid #DDE6F2;background:#F3F7FD;border-radius:12px;padding:14px 18px;margin:16px 0">' +
      '<p style="margin:0 0 6px"><b>Your payment / మీ payment</b></p>' +
      '<p style="margin:0;font-size:14px">' +
        'Amount: <b>₹' + escape_(String(row[2])) + '</b>' + (paidAt ? '<br>Paid on: <b>' + escape_(paidAt) + '</b>' : '') +
        (row[1] ? '<br>Payment ID: <b>' + escape_(String(row[1])) + '</b>' : '') + '</p>' +
    '</div>' +
    '<p>📅 <b>' + escape_(when) + '</b></p>' +
    '<p>Please join the call on your <b>laptop</b>, and keep your <b>phone</b> with you. We will practice on the phone together during the session.<br>' +
    'Call లో laptop తో join అవ్వండి, మీ phone దగ్గర ఉంచుకోండి.</p>' +
    webinar +
    '<p>If you haven\'t yet, join our WhatsApp community for updates:</p>' +
    btn(s.community, 'Join the WhatsApp community', '#25D366') +
    '';
  return { to: buyer.email, name: SENDER_NAME, replyTo: OWNER_EMAIL,
           subject: (first ? first + ', you\'re' : 'You\'re') + ' already registered. See you on ' + Utilities.formatDate(start, 'Asia/Kolkata', 'EEEE'),
           htmlBody: emailLayout_(html) };
}

function doPost(e) {
  try {
    const data = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    if (data.type === 'lead') saveLead_(data);
    else if (data.type === 'paid') {
      // Reaching the success page proves nothing by itself: only Razorpay's answer counts.
      const pid = String(data.payment_id || '');
      if (!hasKeys_()) alertMissingKeys_();
      else if (/^pay_/.test(pid)) recordPayment_(pid, null, 'success page', data);
      else checkRecentPayments();                           // no ID in the redirect: ask Razorpay now
    }
  } catch (err) {
    console.error(err);
  }
  return ContentService.createTextOutput('ok');
}

/** Sheet menu (shows when the script was opened from the sheet via Extensions → Apps Script). */
function onOpen() {
  try {
    SpreadsheetApp.getUi().createMenu('TIC-AI')
      .addItem('Send due messages now', 'runMessages')
      .addItem('Send the website-access test email to me', 'sendAccessTestToMe')
      .addItem('Create website logins for past buyers (no emails)', 'createAccountsForPastBuyers')
      .addItem('Check which package the last payments count as', 'checkPaymentPages')
      .addItem('Send the Mastermind WhatsApp community link to all ₹4999 buyers', 'sendMastermindCommunityToAll')
      .addItem('Send all 5 test messages to me', 'sendTestToMe')
      .addItem('Resend already-sent emails to all buyers', 'resendToAllBuyers')
      .addItem('Send all 5 test messages to the latest form entry', 'sendTestToLatestLead')
      .addToUi();
  } catch (err) { /* not opened from the sheet */ }
}

/**
 * Runs every minute (installed by setup(), or switched over automatically from the old
 * 5-minute timer). Every minute: ask Razorpay for new payments — a new one is recorded, its
 * website access unlocked and its welcome sent at once (recordPayment_ → runMessages).
 * Every 5 minutes: the rest (scheduled messages, Paid tabs). Kept light because Google allows
 * free accounts about 90 minutes of timer run time a day.
 */
function tick() {
  // Skip if the previous run is still busy, so two runs never send the same email twice.
  const cache = CacheService.getScriptCache();
  if (cache.get('TICK_RUNNING')) return;
  cache.put('TICK_RUNNING', '1', 240);
  try {
    try { oneTimeUpdates_(); } catch (err) { console.error(err); }
    try { checkRecentPayments(); } catch (err) { console.error(err); }
    const props = PropertiesService.getScriptProperties();
    const lastFull = Number(props.getProperty('LAST_FULL_TICK') || 0);
    if (Date.now() - lastFull >= 4.5 * 60 * 1000) {
      props.setProperty('LAST_FULL_TICK', String(Date.now()));
      runMessages();
      try { syncPaidTabs_(); } catch (err) { console.error(err); }
    }
  } finally {
    cache.remove('TICK_RUNNING');
  }
}

/** Replaces any 'tick' timer with a 1-minute one. */
function installMinuteTimer_() {
  ScriptApp.getProjectTriggers()
    .filter(t => t.getHandlerFunction() === 'tick' || t.getHandlerFunction() === 'checkRecentPayments')
    .forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('tick').timeBased().everyMinutes(1).create();
}

/* ================= one-time updates (run automatically by the timer) ================= */

/**
 * Sends the webinar-link and thank-you emails NOW to everyone who has paid (Razorpay
 * "captured"), one of each per person, with a copy to you. These early copies are not
 * stamped in the sheet, so the scheduled ones still go at their times (9:00 AM and 12:30 PM IST on workshop day).
 * Runs once automatically after this code is saved; can also be run from the editor.
 */
function sendLiveAndThanksNow() {
  const s = settings_();
  const start = workshopStart_(s);
  const sSend = Object.assign({}, s, { live: s.live || 'https://example.com/webinar-link', testing: 'ON' });   // ON = copy to you
  const sh = sheet_(PAYMENTS_SHEET, PAYMENT_HEADERS);
  if (sh.getLastRow() < 2) return [];
  const rows = sh.getRange(2, 1, sh.getLastRow() - 1, PAYMENT_HEADERS.length).getValues();
  const seen = {}, out = [];
  rows.forEach(r => {
    if (String(r[COL.status - 1]).trim().toLowerCase() !== 'captured') return;
    // Payments from the last 6 hours get the full set of test emails from runMessages instead.
    if (isDate_(r[0]) && r[0].getTime() > Date.now() - 6 * HOUR) return;
    let buyer = { name: String(r[COL.name - 1] || ''), email: String(r[COL.email - 1] || '').trim(),
                  phone: String(r[COL.phone - 1] || '') };
    if (!buyer.name || !buyer.email) {
      const lead = findLead_(buyer.email, buyer.phone);
      if (lead) buyer = { name: buyer.name || lead.name, email: buyer.email || lead.email, phone: buyer.phone || lead.phone };
    }
    const key = buyer.email.toLowerCase() || buyer.phone.replace(/\D/g, '').slice(-10);
    if (!key || seen[key]) return;
    seen[key] = true;
    ['live', 'thanks'].forEach(k => {
      if (MailApp.getRemainingDailyQuota() < 2) return;
      out.push(k + ' → ' + (buyer.email || buyer.phone) + ': ' + sendStage_(k, buyer, sSend, start));
    });
  });
  console.log(out.join('\n') || 'No paid buyers yet.');
  return out;
}

/**
 * Sets the sheet's timezone to IST and re-saves the existing timestamps (column A of
 * Leads and Payments) so rows written while the sheet was on GMT also show India time.
 */
function switchSheetToIST_() {
  const ss = ss_();
  const cols = [LEADS_SHEET, PAYMENTS_SHEET].map(n => ss.getSheetByName(n)).filter(sh => sh && sh.getLastRow() > 1)
    .map(sh => ({ range: sh.getRange(2, 1, sh.getLastRow() - 1, 1) }));
  cols.forEach(c => c.values = c.range.getValues());          // read as real moments in time (old zone)
  ss.setSpreadsheetTimeZone('Asia/Kolkata');
  cols.forEach(c => c.range.setValues(c.values));             // write back: now shown in IST
  SpreadsheetApp.flush();
}

// Test emails go here once, addressed by the name this email typed on the website.
const ONE_TIME_TEST_EMAIL = 'priyankka.156@gmail.com';

/**
 * Runs each update once, the first time the timer fires after this code is saved:
 *  1. moves the Settings date from the old batch (14 Nov 11:00) to 22 Nov 10:00
 *  2. sends the four test emails to ONE_TIME_TEST_EMAIL with the name from the Leads tab
 */
function oneTimeUpdates_() {
  const props = PropertiesService.getScriptProperties();

  // Faster payments: switch the old 5-minute timer to every minute, once.
  if (!props.getProperty('DONE_TICK_1MIN')) {
    props.setProperty('DONE_TICK_1MIN', new Date().toISOString());
    installMinuteTimer_();
  }

  // Show every time in the sheet in India time (it was created on GMT).
  if (ss_().getSpreadsheetTimeZone() !== 'Asia/Kolkata') switchSheetToIST_();

  // Course payments already handled as workshop payments (e.g. a ₹4999 paid before this
  // version): clear their "Website access sent" cell once so they get the course email now.
  if (!props.getProperty('DONE_COURSE_FLOW_V3')) {
    props.setProperty('DONE_COURSE_FLOW_V3', new Date().toISOString());
    const sh = sheet_(PAYMENTS_SHEET, PAYMENT_HEADERS);
    if (sh.getLastRow() >= 2) {
      sh.getRange(2, 1, sh.getLastRow() - 1, PAYMENT_HEADERS.length).getValues().forEach((r, i) => {
        if (String(r[COL.status - 1]).trim().toLowerCase() === 'captured' && planForRow_(r) === 'course' &&
            !/course email/.test(String(r[COL.access - 1]))) sh.getRange(i + 2, COL.access).setValue('');
      });
    }
  }

  // Price change ₹199 → ₹99: rename the "Paid ₹199" tab once (it is rebuilt every 5 minutes anyway).
  if (!props.getProperty('DONE_PAID_99_TAB_V1')) {
    const old = ss_().getSheetByName('Paid ₹199');
    if (old && !ss_().getSheetByName('Paid ₹99')) old.setName('Paid ₹99');
    props.setProperty('DONE_PAID_99_TAB_V1', new Date().toISOString());
  }

  if (!props.getProperty('DONE_WEBINAR_HEADER_V1')) {
    const sh = sheet_(PAYMENTS_SHEET, PAYMENT_HEADERS);
    sh.getRange(1, 13).setValue(PAYMENT_HEADERS[12]);   // "Live link sent" → "Webinar link sent"
    props.setProperty('DONE_WEBINAR_HEADER_V1', new Date().toISOString());
  }

  if (!props.getProperty('DONE_ACCESS_HEADER_V1')) {
    const sh = sheet_(PAYMENTS_SHEET, PAYMENT_HEADERS);
    sh.getRange(1, COL.access).setValue(PAYMENT_HEADERS[COL.access - 1]);
    props.setProperty('DONE_ACCESS_HEADER_V1', new Date().toISOString());
  }

  if (!props.getProperty('DONE_DATE_2026_11_22')) {
    const sh = ensureSettings_();
    const rows = sh.getRange(2, 1, sh.getLastRow() - 1, 2).getValues();
    rows.forEach((r, i) => {
      const v = isDate_(r[1]) ? Utilities.formatDate(r[1], ss_().getSpreadsheetTimeZone(), 'yyyy-MM-dd HH:mm') : String(r[1]).trim();
      if (r[0] === SETTINGS.date[0] && (v === '' || v === '2026-11-14 11:00')) {
        sh.getRange(i + 2, 2).setValue('2026-11-22 10:00');
      }
    });
    props.setProperty('DONE_DATE_2026_11_22', new Date().toISOString());
  }

  // 19 Dec batch: move the Settings date off 22 Nov and empty the November webinar link, so the
  // December emails never carry an old link (the script emails you if it is still empty at 9 AM).
  if (!props.getProperty('DONE_BATCH_2026_12_19')) {
    const sh = ensureSettings_();
    const rows = sh.getRange(2, 1, sh.getLastRow() - 1, 2).getValues();
    rows.forEach((r, i) => {
      const v = isDate_(r[1]) ? Utilities.formatDate(r[1], ss_().getSpreadsheetTimeZone(), 'yyyy-MM-dd HH:mm') : String(r[1]).trim();
      if (r[0] === SETTINGS.date[0] && (v === '' || /2026-11-22 10:00/.test(v))) {
        sh.getRange(i + 2, 2).setValue(SETTINGS.date[1]);
      }
      if (r[0] === SETTINGS.live[0] && /live\.zoho\.in\/(cdwp-ajq-hyr|atcl-vlj-yal)/.test(v)) {
        sh.getRange(i + 2, 2).setValue('');
      }
    });
    props.setProperty('DONE_BATCH_2026_12_19', new Date().toISOString());
  }

  // 19 Dec batch: the two November buyers who missed their workshop join this batch. Their
  // welcome/reminder/webinar/thank-you stamps are cleared so they get the 19 Dec emails
  // (welcome right away, with the new date and WhatsApp link). Website access is kept.
  if (!props.getProperty('DONE_CARRY_2026_12_19')) {
    const ids = ['pay_U1JyRIJiLM2I4k', 'pay_U1vrcy5CEXhTzT'];
    const st = ensureSettings_();
    const srows = st.getRange(2, 1, st.getLastRow() - 1, 2).getValues();
    srows.forEach((r, i) => {
      if (r[0] !== SETTINGS.carry[0]) return;
      const have = String(r[1] || '').split(/[\s,]+/).filter(Boolean);
      ids.forEach(id => { if (have.indexOf(id) === -1) have.push(id); });
      st.getRange(i + 2, 2).setValue(have.join(', '));
    });
    const pay = ss_().getSheetByName(PAYMENTS_SHEET);
    if (pay && pay.getLastRow() > 1) {
      const pids = pay.getRange(2, 2, pay.getLastRow() - 1, 1).getValues();
      pids.forEach((r, i) => {
        if (ids.indexOf(String(r[0]).trim()) === -1) return;
        STAGES.forEach(sg => { if (sg.key !== 'access') pay.getRange(i + 2, sg.col).setValue(''); });
      });
    }
    props.setProperty('DONE_CARRY_2026_12_19', new Date().toISOString());
  }

  // 13 Dec: the welcome again + an early reminder to every ₹99 buyer in the 19 Dec batch, once.
  // Not stamped in the sheet, so the scheduled reminder, webinar link and thank-you still go.
  if (!props.getProperty('DONE_NUDGE_2026_12_13')) {
    props.setProperty('DONE_NUDGE_2026_12_13', new Date().toISOString());   // never twice, even on error
    const s = settings_();
    if (String(s.enabled).trim().toUpperCase() !== 'OFF') {
      const start = workshopStart_(s), bs = batchStart_(s);
      const pay = ss_().getSheetByName(PAYMENTS_SHEET);
      const rows = pay && pay.getLastRow() > 1 ? pay.getRange(2, 1, pay.getLastRow() - 1, PAYMENT_HEADERS.length).getValues() : [];
      const seen = {}, log = [];
      rows.forEach(r => {
        if (String(r[COL.status - 1]).trim().toLowerCase() !== 'captured' || planForRow_(r) !== 'academy') return;
        if (Number(r[2]) !== 99 || !inBatch_(r, bs)) return;   // real ₹99 payments only (no ₹1/₹2 tests)
        const email = String(r[COL.email - 1] || '').trim().toLowerCase();
        if (!email || seen[email]) return;
        seen[email] = true;
        const buyer = { name: String(r[COL.name - 1] || ''), email: email, phone: String(r[COL.phone - 1] || '') };
        log.push(email + ' — welcome: ' + sendStage_('welcome', buyer, s, start) + ' | reminder: ' + sendStage_('nudge', buyer, s, start));
      });
      MailApp.sendEmail(OWNER_EMAIL, 'Sent: welcome + early reminder to ' + log.length + ' ₹99 buyers',
        (log.join('\n') || 'No ₹99 buyers in the current batch.') + '\n\nThe scheduled reminder, webinar link and thank-you still go as normal.');
    }
  }

  // New WhatsApp community for ₹99 buyers (Dec 2026): swap the old link in Settings once.
  if (!props.getProperty('DONE_WA_COMMUNITY_2026_12')) {
    const sh = ensureSettings_();
    const rows = sh.getRange(2, 1, sh.getLastRow() - 1, 2).getValues();
    rows.forEach((r, i) => {
      if (r[0] === SETTINGS.community[0] && /KUMcVB1BMy64Pvjbu79zj0/.test(String(r[1]))) {
        sh.getRange(i + 2, 2).setValue(SETTINGS.community[1]);
      }
    });
    props.setProperty('DONE_WA_COMMUNITY_2026_12', new Date().toISOString());
  }

  // Early test copies sent before a stage opened were stamped by an older version; clear
  // them once so the real reminder / webinar link / thank-you still go on schedule.
  if (!props.getProperty('DONE_CLEAR_EARLY_STAMPS_V1')) {
    props.setProperty('DONE_CLEAR_EARLY_STAMPS_V1', new Date().toISOString());
    const start = workshopStart_(settings_()).getTime(), now = Date.now();
    const opens = { reminder: start - 16 * HOUR, live: start - 60 * MIN,
                    thanks: start + (WORKSHOP_HOURS + 0.5) * HOUR };
    const sh = sheet_(PAYMENTS_SHEET, PAYMENT_HEADERS);
    if (sh.getLastRow() >= 2) {
      const rows = sh.getRange(2, 1, sh.getLastRow() - 1, PAYMENT_HEADERS.length).getValues();
      rows.forEach((r, i) => STAGES.forEach(st => {
        if (opens[st.key] && now < opens[st.key] && r[st.col - 1] !== '') {
          sh.getRange(i + 2, st.col).setValue('');
          if (/^pay_/.test(String(r[1]))) props.setProperty('PREVIEW_' + r[1], String(now));   // already previewed
        }
      }));
    }
  }

  if (!props.getProperty('DONE_PREVIEW_LIVE_THANKS_V1')) {
    props.setProperty('DONE_PREVIEW_LIVE_THANKS_V1', new Date().toISOString());   // set first: never twice
    sendLiveAndThanksNow();
  }

  if (!props.getProperty('DONE_TEST_EMAILS_V3')) {
    props.setProperty('DONE_TEST_EMAILS_V3', new Date().toISOString());   // set first: never sends twice
    const lead = findLead_(ONE_TIME_TEST_EMAIL, '') || { name: '', phone: '', email: ONE_TIME_TEST_EMAIL };
    lead.email = ONE_TIME_TEST_EMAIL;
    const s = settings_();
    const start = workshopStart_(s);
    const sTest = Object.assign({}, s, { live: s.live || 'https://example.com/webinar-link' });
    const out = STAGES.map(st => st.key + ': ' + sendStage_(st.key, lead, sTest, start));
    MailApp.sendEmail(OWNER_EMAIL, 'TIC-AI: script updated ✅ test emails sent',
      'The new script is running.\n\nWorkshop date in Settings: ' + settings_().date +
      '\nTest emails sent to ' + (lead.name || '(no name)') + ' <' + lead.email + '>:\n' + out.join('\n') +
      '\n\nSheet: ' + ss_().getUrl());
  }
}

/* ================= leads ================= */

function saveLead_(d) {
  if (!d.phone && !d.email) return;
  sheet_(LEADS_SHEET, LEAD_HEADERS).appendRow([
    new Date(), clean_(d.name), clean_(d.phone), clean_(d.email),
    clean_(d.business), clean_(d.lang), clean_(d.page)
  ]);
}

/* ================= payments ================= */

/** Looks at the last 2 hours of Razorpay payments (only when API keys are set). */
function checkRecentPayments() {
  if (!hasKeys_()) return;
  const props = PropertiesService.getScriptProperties();
  const now = Math.floor(Date.now() / 1000);
  const lastRun = Number(props.getProperty('LAST_RAZORPAY_CHECK') || 0);
  // From 2 h before the last check (overlap is safe: duplicates are skipped); first run: last 7 days.
  let from = lastRun ? lastRun - 2 * 3600 : now - 7 * 24 * 3600;
  for (let page = 0; page < 10; page++) {
    const res = razorpay_('/v1/payments?count=100&from=' + from + '&to=' + now + '&skip=' + page * 100);
    const items = res.items || [];
    items.forEach(p => recordPayment_(p.id, p, 'Razorpay', null));
    if (items.length < 100) break;
  }
  props.setProperty('LAST_RAZORPAY_CHECK', String(now));
}

/** Emails you (once a day) that payments can't be confirmed until the Razorpay keys are added. */
function alertMissingKeys_() {
  const props = PropertiesService.getScriptProperties();
  const today = Utilities.formatDate(new Date(), 'Asia/Kolkata', 'yyyy-MM-dd');
  if (props.getProperty('KEYS_ALERT') === today) return;
  props.setProperty('KEYS_ALERT', today);
  MailApp.sendEmail(OWNER_EMAIL, '⚠️ A buyer reached the success page - add Razorpay keys to confirm payments',
    'Someone just reached the payment success page, but the script cannot ask Razorpay whether the payment ' +
    'succeeded, so nothing was added to the Payments tab and no emails were sent.\n\n' +
    'Add RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET in Apps Script → Project Settings → Script properties. ' +
    'Within a minute the script then picks up every successful payment from the last 7 days, adds it ' +
    'to the sheet and sends the welcome email.\n\n' + ss_().getUrl());
}

/**
 * Records one payment only if Razorpay confirms it is captured (successful) and for ₹99.
 * Nothing is recorded without the Razorpay API keys.
 */
function recordPayment_(paymentId, payment, via, hint) {
  if (!/^pay_[A-Za-z0-9]{6,30}$/.test(paymentId)) return;

  let recorded = false;
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const sh = sheet_(PAYMENTS_SHEET, PAYMENT_HEADERS);
    if (alreadyRecorded_(sh, paymentId)) return;

    if (!payment && !hasKeys_()) return;                 // can't confirm with Razorpay
    const p = payment || razorpay_('/v1/payments/' + paymentId);
    if (p.status !== 'captured' || !isRecordedAmount_(p.amount)) return;   // only successful ₹99 / ₹4999 (₹1 while testing)

    const notes = p.notes || {};
    let email = p.email || notes.email || (hint && hint.email) || '';
    let phone = p.contact || notes.phone || notes.whatsapp || (hint && hint.phone) || '';
    // The name typed on the website form wins; Razorpay's fields are the fallback.
    const lead = findLead_(email, phone);
    const name = (hint && hint.name) || (lead && lead.name) ||
                 notes.name || notes.full_name || notes.customer_name || '';
    email = email || (lead && lead.email) || '';
    phone = phone || (lead && lead.phone) || '';

    sh.appendRow([
      new Date(p.created_at * 1000), p.id, p.amount / 100, clean_(name), clean_(email), clean_(phone),
      p.method || '', p.status, via + (isCoursePagePayment_(p) ? ' · ' + COURSE_PAGE_MARK : ''),
      clean_(JSON.stringify(notes)), '', '', '', ''
    ]);
    SpreadsheetApp.flush();
    notifyOwner_(p, name, email, phone, via);
    recorded = p.status === 'captured';
  } finally {
    lock.releaseLock();
  }
  if (recorded) runMessages();   // send the welcome straight away
}

function alreadyRecorded_(sh, paymentId) {
  const last = sh.getLastRow();
  if (last < 2) return false;
  return sh.getRange(2, 2, last - 1, 1).getValues().some(r => r[0] === paymentId);
}

/* ================= buyer messages ================= */

/** Sends every message that is due to every verified buyer. Safe to run any time. */
function runMessages() {
  const s = settings_();
  if (String(s.enabled).trim().toUpperCase() === 'OFF') return;
  const start = workshopStart_(s);

  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const sh = sheet_(PAYMENTS_SHEET, PAYMENT_HEADERS);
    const last = sh.getLastRow();
    if (last < 2) return;
    const rows = sh.getRange(2, 1, last - 1, PAYMENT_HEADERS.length).getValues();
    const now = Date.now();
    const bs = batchStart_(s);   // earlier batches: no more emails, and they don't count as "already sent"

    // One set of messages per person: a buyer who paid more than once is messaged once per stage.
    const buyerKey = r => {
      const e = String(r[COL.email - 1] || '').trim().toLowerCase();
      const ph = String(r[COL.phone - 1] || '').replace(/\D/g, '').slice(-10);
      return e || ph;
    };
    const DUP = 'not sent — same person already received this';
    const COURSE_SKIP = 'not sent — ₹4999 course payment (gets the course email instead)';
    const REFUNDED = 'not sent — payment no longer successful in Razorpay';
    const sentTo = {};   // stage key -> { buyerKey: true }
    STAGES.forEach(st => sentTo[st.key] = {});
    rows.forEach(r => {
      if (String(r[COL.status - 1]).trim().toLowerCase() !== 'captured' || !inBatch_(r, bs)) return;
      STAGES.forEach(st => {
        const v = String(r[st.col - 1] || '');
        if (v && v.indexOf('not sent') === -1 && buyerKey(r)) sentTo[st.key][buyerKey(r)] = true;
      });
    });

    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      const status = String(r[COL.status - 1]).trim().toLowerCase();
      if (status !== 'captured') continue;   // confirmed by Razorpay only
      if (!inBatch_(r, bs)) continue;         // an earlier batch: done
      const testingNow = String(s.testing).trim().toUpperCase() === 'ON';
      const pid = String(r[1] || '');
      // Testing: a payment from the last 6 hours gets all four emails once, right away —
      // whichever copy of the script recorded it (the published copy may only send the welcome).
      const props = PropertiesService.getScriptProperties();
      const paidAt = isDate_(r[0]) ? r[0].getTime() : 0;
      const allNow = testingNow && /^pay_/.test(pid) && paidAt > now - 6 * HOUR &&
                     !props.getProperty('PREVIEW_' + pid);
      const due = STAGES.filter(st => r[st.col - 1] === '' && (allNow || st.due(now, start.getTime())));
      if (!due.length) { if (allNow) props.setProperty('PREVIEW_' + pid, String(now)); continue; }

      // Re-confirm with Razorpay before messaging: a refunded payment gets nothing more.
      if (hasKeys_() && /^pay_/.test(pid)) {
        try {
          const p = razorpay_('/v1/payments/' + pid);
          if (p.status !== 'captured') {
            sh.getRange(i + 2, COL.status).setValue(p.status);
            due.forEach(st => sh.getRange(i + 2, st.col).setValue(REFUNDED));
            continue;
          }
        } catch (err) { console.error(err); continue; }   // try again next run
      }
      const buyer = { name: String(r[COL.name - 1] || ''), email: String(r[COL.email - 1] || ''),
                      phone: String(r[COL.phone - 1] || '') };
      if (!buyer.name || !buyer.email || !buyer.phone) {
        const lead = findLead_(buyer.email, buyer.phone);
        if (lead) {
          [['name', COL.name], ['email', COL.email], ['phone', COL.phone]].forEach(([k, c]) => {
            if (!buyer[k] && lead[k]) { buyer[k] = lead[k]; sh.getRange(i + 2, c).setValue(clean_(lead[k])); }
          });
        }
      }

      // ₹4999 course payment: unlock the course and send the "payment received" email instead
      // of the workshop emails. Stamped in "Website access sent"; workshop columns say why not.
      if (planForRow_(r) === 'course') {
        if (r[COL.access - 1] === '') {
          if (MailApp.getRemainingDailyQuota() < 1) { console.error('Daily email quota used up; will retry.'); return; }
          const acct = ensureAcademyAccount_(buyer, 'course');
          const result = sendStage_('course', Object.assign({ newAccount: acct.status === 'created' }, buyer), s, start) +
                         ' · ₹4999 course email · ' + acct.note;
          sh.getRange(i + 2, COL.access).setValue(result);
          r[COL.access - 1] = result;
        }
        STAGES.forEach(st => {
          if (st.key !== 'access' && r[st.col - 1] === '') sh.getRange(i + 2, st.col).setValue(COURSE_SKIP);
        });
        if (allNow) props.setProperty('PREVIEW_' + pid, String(now));
        continue;
      }

      for (const st of due) {
        if (st.key === 'live' && !s.live && !allNow) { alertMissingLiveLink_(); continue; }
        const k = buyerKey(r) || buyerKey([0, 0, 0, 0, buyer.email, buyer.phone]);
        const testing = String(s.testing).trim().toUpperCase() === 'ON';
        // Website login: create it (or upgrade ₹99 → ₹4999) before the access email goes out.
        // Runs even for a repeat buyer, so a later ₹4999 payment still upgrades the account.
        const acctNote = st.key === 'access' ? ' · ' + ensureAcademyAccount_(buyer, planForRow_(r)).note : '';
        if (!testing && k && sentTo[st.key][k]) { sh.getRange(i + 2, st.col).setValue(DUP + acctNote); r[st.col - 1] = DUP; continue; }
        if (MailApp.getRemainingDailyQuota() < 1) { console.error('Daily email quota used up; will retry.'); return; }
        // Testing preview of a later email (sent early): don't stamp it, so the real one still
        // goes at its scheduled time (6 PM the day before, 9 AM webinar link, 12:30 PM thank-you).
        const preview = allNow && st.key !== 'welcome' && !st.due(now, start.getTime());
        const sSend = (allNow && !s.live) ? Object.assign({}, s, { live: 'https://example.com/webinar-link' }) : s;
        const result = sendStage_(st.key, buyer, sSend, start) + acctNote;
        if (preview) continue;
        sh.getRange(i + 2, st.col).setValue(result);
        r[st.col - 1] = result;
        if (k) sentTo[st.key][k] = true;
      }
      if (allNow) props.setProperty('PREVIEW_' + pid, String(now));   // test emails sent once
    }
  } finally {
    lock.releaseLock();
  }
}

/** Sends one message (email + WhatsApp) and returns the text stamped in the sheet. */
function sendStage_(key, buyer, s, start) {
  const m = message_(key, buyer, s, start);
  const parts = [];

  if (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(buyer.email)) {
    try {
      const opts = { to: buyer.email, name: SENDER_NAME, replyTo: OWNER_EMAIL,
                     subject: m.subject, htmlBody: emailLayout_(m.html) };
      // Testing: you get a copy of every email a buyer receives.
      if (String(s.testing).trim().toUpperCase() === 'ON' && buyer.email.toLowerCase() !== OWNER_EMAIL) opts.bcc = OWNER_EMAIL;
      MailApp.sendEmail(opts);
      parts.push('Email ✓');
    } catch (err) { parts.push('Email ✗ ' + err.message); }
  } else {
    parts.push('no email');
  }

  if (!m.waTemplate) {
    // email only (no approved WhatsApp template for this message)
  } else if (waConfigured_()) {
    const to = normalizePhone_(buyer.phone);
    if (!to) parts.push('no WhatsApp number');
    else {
      const res = waSend_(to, m.waTemplate, m.waParams);
      parts.push(res.ok ? 'WA ✓' : 'WA ✗ ' + res.error);
    }
  } else {
    parts.push('WA off');
  }
  return Utilities.formatDate(new Date(), 'Asia/Kolkata', 'dd MMM HH:mm') + ' · ' + parts.join(' · ');
}

/** The four messages. Email HTML + the WhatsApp template name and its {{1}}, {{2}}… values. */
function message_(key, b, s, start) {
  const fullName = String(b.name || '').trim();
  const first = fullName.split(/\s+/)[0] || 'there';
  const hi = fullName
    ? '<p>నమస్కారం ' + escape_(fullName) + ' గారు 🙏<br>Hi ' + escape_(first) + ',</p>'
    : '<p>నమస్కారం 🙏<br>Hi there,</p>';
  const nm = fullName ? first + ', ' : '';
  const day = Number(Utilities.formatDate(start, 'Asia/Kolkata', 'd'));
  const suffix = (day % 100 >= 11 && day % 100 <= 13) ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[day % 10] || 'th');
  const time = Utilities.formatDate(start, 'Asia/Kolkata', 'h:mm a') + ' IST';
  // e.g. "Saturday, 19th December 2026 at 10:00 AM IST"
  const when = Utilities.formatDate(start, 'Asia/Kolkata', 'EEEE') + ', ' + day + suffix + ' ' +
               Utilities.formatDate(start, 'Asia/Kolkata', 'MMMM yyyy') + ' at ' + time;
  const dayShort = Utilities.formatDate(start, 'Asia/Kolkata', 'EEEE');   // e.g. "Saturday"
  const button = (url, label, color) => '<p style="margin:22px 0"><a href="' + escape_(url) +
    '" style="background:' + color + ';color:#fff;text-decoration:none;font-weight:700;padding:12px 22px;border-radius:10px;display:inline-block">' +
    label + '</a></p>';
  const devices =
    '<p>Please join the call on your <b>laptop</b>, and keep your <b>phone</b> with you. We will practice on the phone together during the session.<br>' +
    'Call లో laptop తో join అవ్వండి, మీ phone దగ్గర ఉంచుకోండి. Session లో phone మీద కలిసి practice చేద్దాం.</p>';
  const loginBox = (pwLine) =>
    '<div style="border:1px solid #e3ca7d;background:#fdfbf3;border-radius:12px;padding:14px 18px;margin:18px 0">' +
      '<p style="margin:0 0 8px"><b>Your login details / మీ login వివరాలు</b></p>' +
      '<p style="margin:0">Login page: <a href="' + ACADEMY_URL + 'login">' + ACADEMY_URL.replace(/^https:\/\//, '') + 'login</a><br>' +
      'Login ID: <b>' + escape_(b.email) + '</b> (the email you registered with)<br>' + pwLine + '</p>' +
    '</div>';
  // ₹4999 buyers: the TICAI Mastermind announcements community on WhatsApp.
  const mmLink = s.mastermind || SETTINGS.mastermind[1];
  const mmCommunity =
    '<div style="border:1px solid #bfe9cf;background:#f2fbf5;border-radius:12px;padding:14px 18px;margin:18px 0">' +
      '<p style="margin:0"><b>Join the TICAI Mastermind announcements community on WhatsApp</b> — live session dates, ' +
      'webinar links and recordings are announced here first.<br>' +
      'TICAI Mastermind WhatsApp announcements community లో join అవ్వండి — live sessions, webinar links, recordings ఇక్కడే ముందుగా చెప్తాం.</p>' +
      button(mmLink, 'Join the Mastermind community', '#25D366') +
    '</div>';
  const appBox =
    '<div style="border-top:1px solid #eee;margin-top:22px;padding-top:16px">' +
      '<p style="margin:0">You can also add TIC AI to your phone, so your courses are one tap away.<br>' +
      'TIC AI ని మీ phone home screen కి add చేసుకుంటే, courses ఒక్క tap లో open అవుతాయి.</p>' +
      button(ACADEMY_APP_URL, 'Install the TIC AI app', '#B8892A') +
      '<p style="font-size:13px;color:#47576B;margin:0">Android: tap the button, then "Install". iPhone: open the link in Safari, tap Share, then "Add to Home Screen".</p>' +
    '</div>';

  switch (key) {
    case 'welcome': return {
      subject: '🎉 ' + (fullName ? first + ', you\'re in!' : 'You\'re in!') + ' See you on ' + dayShort,
      html: hi +
            '<p><b>Congratulations on taking your first step to transform your business using AI!</b> Your seat is confirmed, and we\'re really glad you\'re joining us.<br>' +
            'AI తో మీ business ని మార్చే మొదటి అడుగు వేసినందుకు అభినందనలు! మీ seat confirm అయింది.</p>' +
            '<p>📅 <b>' + escape_(when) + '</b></p>' +
            devices +
            '<p>One thing to do now: join our WhatsApp community. That\'s where we share updates, and where you\'ll meet other business owners like you.<br>' +
            'ఇప్పుడే మా WhatsApp community లో join అవ్వండి. Updates అక్కడే పెడతాం.</p>' +
            button(s.community, 'Join the WhatsApp community', '#25D366') +
            '<p>We\'ll email you the webinar link one hour before we start. If you have any question before then, just reply to this email.</p>',
      waTemplate: 'sntg_welcome', waParams: [first, when, s.community]
    };
    case 'access': return {
      subject: (fullName ? first + ', your' : 'Your') + ' complimentary TIC AI Academy access is ready',
      html: hi +
            '<p>As a workshop participant, you get <b>complimentary access to TIC AI Academy</b>, our learning website.<br>' +
            'Workshop లో join అయినందుకు, మా learning website <b>TIC AI Academy</b> కి మీకు complimentary access ఇస్తున్నాం.</p>' +
            loginBox('Temporary password: <code style="font-size:16px;background:#fff;border:1px solid #e3ca7d;border-radius:6px;padding:2px 8px">' + ACADEMY_TEMP_PASSWORD + '</code>') +
            '<p>Once you\'re in, you can set your own password from "My account".<br>' +
            'Login అయిన తర్వాత "My account" లో మీ సొంత password పెట్టుకోవచ్చు.</p>' +
            '<p style="font-size:13px;color:#47576B">Already changed your password? Use yours. Forgot it? Tap "Forgot password?" on the login page.</p>' +
            appBox,
      waTemplate: null, waParams: []
    };
    case 'course': {
      const loginUrl = ACADEMY_URL + 'login?email=' + encodeURIComponent(String(b.email || '').trim()) +
                       '&next=' + encodeURIComponent('/courses') +
                       (b.newAccount ? '#pw=' + encodeURIComponent(ACADEMY_TEMP_PASSWORD) : '');
      return {
        subject: (fullName ? first + ', welcome' : 'Welcome') + ' to TICAI Mastermind',
        html: hi +
              '<p><b>Congratulations on taking the next step to transform your business using AI!</b> Your ₹4999 payment is received, and you are now a <b>TICAI Mastermind</b> member.<br>' +
              'మీ ₹4999 payment అందింది. మీరు ఇప్పుడు <b>TICAI Mastermind</b> సభ్యులు.</p>' +
              '<p>On TIC AI Academy you can now use <b>Live sessions</b> (recordings of every live session), Vyapar GPT and the Community. ' +
              'The <b>courses will open soon</b> — we will announce it in the Mastermind WhatsApp community.<br>' +
              'TIC AI Academy లో ఇప్పుడు <b>Live sessions</b> (ప్రతి live session recording), Vyapar GPT, Community వాడుకోవచ్చు. ' +
              '<b>Courses త్వరలో open అవుతాయి</b> — Mastermind WhatsApp community లో చెప్తాం.</p>' +
              mmCommunity +
              loginBox(b.newAccount
                ? 'Password: <code style="font-size:16px;background:#fff;border:1px solid #e3ca7d;border-radius:6px;padding:2px 8px">' + ACADEMY_TEMP_PASSWORD + '</code>'
                : 'Password: your current password (forgot it? tap "Forgot password?" on the login page)') +
              '<p style="font-size:13px;color:#47576B">Already logged in? Open <b>My account</b> and tap <b>refresh my access</b>, or log out and log in again.<br>' +
              'ఇప్పటికే login అయి ఉంటే, <b>My account</b> లో <b>refresh my access</b> నొక్కండి.</p>' +
              appBox,
        waTemplate: null, waParams: []
      };
    }
    case 'mmcommunity': return {
      subject: (fullName ? first + ', join' : 'Join') + ' the TICAI Mastermind announcements community',
      html: hi +
            '<p>As a <b>TICAI Mastermind</b> member, please join our new WhatsApp announcements community. ' +
            'Live session dates, webinar links and new recordings are announced here first.<br>' +
            '<b>TICAI Mastermind</b> సభ్యులుగా మా కొత్త WhatsApp announcements community లో join అవ్వండి. ' +
            'Live sessions, webinar links, కొత్త recordings ఇక్కడే ముందుగా చెప్తాం.</p>' +
            button(mmLink, 'Join the Mastermind community', '#25D366') +
            '<p style="font-size:13px;color:#47576B">Your recordings are on TIC AI Academy → Live sessions: ' +
            '<a href="' + ACADEMY_URL + 'live">' + ACADEMY_URL.replace(/^https:\/\//, '') + 'live</a></p>',
      waTemplate: null, waParams: []
    };
    case 'reminder': return {
      subject: (fullName ? first + ', see' : 'See') + ' you tomorrow at ' + time,
      html: hi +
            '<p>Just a friendly reminder: our workshop is <b>tomorrow</b>. We\'re looking forward to seeing you.<br>' +
            'మన workshop <b>రేపే</b>. మిమ్మల్ని కలవడానికి ఎదురు చూస్తున్నాం.</p>' +
            '<p>📅 <b>' + escape_(when) + '</b></p>' +
            devices +
            '<p>Please keep both charged and your internet on. We\'ll send the webinar link one hour before we start.</p>' +
            button(s.community, 'Open the WhatsApp community', '#25D366'),
      waTemplate: 'sntg_reminder', waParams: [first, when]
    };
    case 'nudge': return {
      subject: (fullName ? first + ', see' : 'See') + ' you on ' + dayShort + ', ' + day + suffix + ' ' +
               Utilities.formatDate(start, 'Asia/Kolkata', 'MMMM') + ' at ' + time,
      html: hi +
            '<p>A quick reminder: your seat for our workshop is confirmed, and we\'re looking forward to seeing you.<br>' +
            'మీ workshop seat confirm అయింది. మిమ్మల్ని కలవడానికి ఎదురు చూస్తున్నాం.</p>' +
            '<p>📅 <b>' + escape_(when) + '</b></p>' +
            '<p>Please block this time in your calendar now.<br>ఈ సమయాన్ని ఇప్పుడే మీ calendar లో పెట్టుకోండి.</p>' +
            devices +
            '<p>We\'ll send the webinar link one hour before we start. If you haven\'t yet, join our WhatsApp community for updates:</p>' +
            button(s.community, 'Join the WhatsApp community', '#25D366'),
      waTemplate: null, waParams: []
    };
    case 'live': return {
      subject: (fullName ? first + ', we' : 'We') + ' start at ' + time + '. Here is your webinar link',
      html: hi +
            '<p>We start at <b>' + escape_(time) + '</b> today. Please join a few minutes early, so we can begin on time.<br>' +
            'ఈరోజు <b>' + escape_(time) + '</b> కి మొదలుపెడతాం. కొన్ని నిమిషాలు ముందే join అవ్వండి.</p>' +
            button(s.live, 'Join the webinar', '#004AAD') +
            '<p style="color:#47576B">Webinar link: ' + escape_(s.live) + '</p>' +
            devices +
            '<p>See you shortly!</p>',
      waTemplate: 'sntg_live_link', waParams: [first, time, s.live]
    };
    case 'thanks': return {
      subject: 'Thank you for coming' + (fullName ? ', ' + first : ''),
      html: hi +
            '<p>Thank you for spending your morning with us. <b>We are proud of you</b> for joining the call, learning, and practicing techniques you can now use in your own business.<br>' +
            'మాతో ఈ సమయం గడిపినందుకు ధన్యవాదాలు. Call లో join అయి, నేర్చుకుని, మీ business లో వాడగలిగే techniques practice చేసినందుకు <b>మీ గురించి గర్వంగా ఉంది</b>.</p>' +
            '<p>Start with one small task this week, and keep going from there.<br>' +
            'ఈ వారం ఒక చిన్న పనితో మొదలుపెట్టండి.</p>' +
            '<p>Stay in the WhatsApp community. We keep sharing tips there, and it\'s a good place to ask when you get stuck.</p>' +
            button(s.community, 'WhatsApp community', '#25D366'),
      waTemplate: 'sntg_thank_you', waParams: [first, s.feedback || s.community]
    };
  }
}

function emailLayout_(inner) {
  return '<div style="font-family:Arial,sans-serif;font-size:15px;line-height:1.6;color:#04101F;max-width:560px">' +
         inner + '<p style="margin-top:26px">Regards,<br><b>Team TIC AI</b><br>' +
         '<span style="color:#47576B;font-size:13px">Telugu International Council for AI in Business</span></p>' +
         '<p style="color:#7A8CA3;font-size:12px">Have a question? Just reply to this email. We read every reply.</p></div>';
}

/** Emails you once a day if the webinar-link stage is due but the webinar link is empty. */
function alertMissingLiveLink_() {
  const props = PropertiesService.getScriptProperties();
  const today = Utilities.formatDate(new Date(), 'Asia/Kolkata', 'yyyy-MM-dd');
  if (props.getProperty('LIVE_LINK_ALERT') === today) return;
  props.setProperty('LIVE_LINK_ALERT', today);
  MailApp.sendEmail(OWNER_EMAIL, '⚠️ Add the webinar link - workshop starts within the hour',
    'Buyers are waiting for the webinar link. Paste it in the Settings tab ("' + SETTINGS.live[0] +
    '") and it goes out within 5 minutes: ' + ss_().getUrl());
}

/** Sends all four messages to you (OWNER_EMAIL + your WhatsApp from Settings). Changes nothing in the sheet. */
function sendTestToMe() {
  const s = settings_();
  const start = workshopStart_(s);
  const me = { name: 'Test', email: OWNER_EMAIL, phone: String(s.ownerWa || '') };
  const sTest = Object.assign({}, s, { live: s.live || 'https://example.com/webinar-link' });
  const out = STAGES.map(st => st.key + ': ' + sendStage_(st.key, me, sTest, start));
  console.log(out.join('\n'));
  return out;
}

/** Sends just the "free access to our website" email to you (subns24@gmail.com). Changes nothing in the sheet. */
function sendAccessTestToMe() {
  const s = settings_();
  const out = sendStage_('access', { name: 'Test', email: OWNER_EMAIL, phone: '' }, s, workshopStart_(s));
  console.log('Website-access test email → ' + OWNER_EMAIL + ': ' + out);
  return out;
}

/**
 * Finds what a buyer typed on the website (Leads tab), matching by email or by the
 * last 10 digits of the phone number. The most recent matching entry wins.
 */
function findLead_(email, phone) {
  const sh = ss_().getSheetByName(LEADS_SHEET);
  if (!sh || sh.getLastRow() < 2) return null;
  const e = String(email || '').trim().toLowerCase();
  const ph = String(phone || '').replace(/\D/g, '').slice(-10);
  if (!e && ph.length < 10) return null;
  const rows = sh.getRange(2, 1, sh.getLastRow() - 1, 4).getValues();   // time, name, whatsapp, email
  for (let i = rows.length - 1; i >= 0; i--) {
    const rEmail = String(rows[i][3] || '').trim().toLowerCase();
    const rPhone = String(rows[i][2] || '').replace(/\D/g, '').slice(-10);
    if ((e && rEmail === e) || (ph.length === 10 && rPhone === ph)) {
      return { name: String(rows[i][1] || '').trim(), phone: String(rows[i][2] || ''), email: String(rows[i][3] || '') };
    }
  }
  return null;
}

/**
 * Sends again every message a verified buyer has already received (now with their name),
 * then stamps the new send time. Messages not yet due are left for their normal time.
 * Run from the editor or the SNTG menu.
 */
function resendToAllBuyers() {
  const sh = sheet_(PAYMENTS_SHEET, PAYMENT_HEADERS);
  const last = sh.getLastRow();
  if (last < 2) { console.log('No buyers yet.'); return 0; }
  const rows = sh.getRange(2, 1, last - 1, PAYMENT_HEADERS.length).getValues();
  let cleared = 0;
  rows.forEach((r, i) => {
    const status = String(r[COL.status - 1]).trim().toLowerCase();
    if (status !== 'captured') return;
    STAGES.forEach(st => {
      if (r[st.col - 1] !== '') { sh.getRange(i + 2, st.col).setValue(''); cleared++; }
    });
  });
  SpreadsheetApp.flush();
  runMessages();   // re-sends whatever is due now (the welcome always is)
  console.log('Cleared ' + cleared + ' sent stamps and re-sent due messages.');
  return cleared;
}

/**
 * Sends all four messages to the most recent person in the Leads tab, using the name and
 * email they typed on the website. For testing with your own form entry. Changes nothing.
 */
function sendTestToLatestLead() {
  const sh = ss_().getSheetByName(LEADS_SHEET);
  if (!sh || sh.getLastRow() < 2) throw new Error('No form entries in the Leads tab yet.');
  const r = sh.getRange(sh.getLastRow(), 1, 1, 4).getValues()[0];   // time, name, whatsapp, email
  const lead = { name: String(r[1] || '').trim(), phone: String(r[2] || ''), email: String(r[3] || '').trim() };
  if (!lead.email) throw new Error('The latest form entry has no email.');
  const s = settings_();
  const start = workshopStart_(s);
  const sTest = Object.assign({}, s, { live: s.live || 'https://example.com/webinar-link' });
  const out = STAGES.map(st => st.key + ': ' + sendStage_(st.key, lead, sTest, start));
  console.log('Sent to ' + lead.name + ' <' + lead.email + '>\n' + out.join('\n'));
  return out;
}

/** Menu helper: for the last 5 payments, shows which package each counts as. */
function checkPaymentPages() {
  const res = razorpay_('/v1/payments?count=5');
  const out = (res.items || []).map(p => p.id + ' · ₹' + p.amount / 100 + ' · ' + (p.email || '') + ' → ' +
    (isCoursePagePayment_(p) ? '₹4999 COURSE' : 'workshop (₹' + (p.amount / 100) + ')'));
  const text = '₹4999 = course (₹2 while Testing is ON); everything else = workshop.\n\n' + out.join('\n');
  console.log(text);
  try { SpreadsheetApp.getUi().alert(text); } catch (e) { /* run from the editor */ }
  return text;
}

/* ================= Website logins (Supabase Auth) ================= */

/** Plan for a payment amount in rupees: ₹4999 → 'course', anything else → 'academy'. */
function planForAmount_(rupees) {
  return Number(rupees) === COURSE_AMOUNT_PAISE / 100 ? 'course' : 'academy';
}

/** Plan for one Payments row: ₹4999 (₹2 while testing) or marked "₹4999 course page" → 'course'. */
function planForRow_(r) {
  if (Number(r[2]) === COURSE_AMOUNT_PAISE / 100) return 'course';
  if (Number(r[2]) === COURSE_TEST_AMOUNT_PAISE / 100 && isCourseTestAmount_(COURSE_TEST_AMOUNT_PAISE)) return 'course';
  return String(r[8] || '').indexOf(COURSE_PAGE_MARK) !== -1 ? 'course' : 'academy';
}

/** True for a ₹4999 course payment: ₹4999, or ₹2 while Testing is ON. */
function isCoursePagePayment_(p) {
  return !!p && (p.amount === COURSE_AMOUNT_PAISE || isCourseTestAmount_(p.amount));
}

/**
 * Makes sure the buyer has a website login. New account: password ACADEMY_TEMP_PASSWORD, email
 * already confirmed, plan in app_metadata.plan (students cannot change it). Existing account:
 * password left alone; plan only ever goes up (academy → course).
 * Returns { status: 'created'|'exists'|'upgraded'|'off'|'error', note } — note is stamped in the sheet.
 */
function ensureAcademyAccount_(buyer, plan) {
  plan = plan === 'course' ? 'course' : 'academy';
  const key = PropertiesService.getScriptProperties().getProperty('SUPABASE_SERVICE_KEY');
  const email = String(buyer.email || '').trim().toLowerCase();
  if (!key) return { status: 'off', note: 'account not created (SUPABASE_SERVICE_KEY not set)' };
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return { status: 'error', note: 'account ✗ no valid email' };
  // The key goes in the apikey header only: that works for both the new sb_secret_… keys and
  // the legacy service_role key (Supabase rejects an sb_secret_ key sent as a Bearer token).
  const headers = { apikey: key };
  const fail = (code, body) => {
    let msg = body;
    try { const j = JSON.parse(body); msg = j.msg || j.message || j.error_description || j.error || body; } catch (e) {}
    console.error('Supabase ' + code + ': ' + body);
    return { status: 'error', note: 'account ✗ Supabase ' + code + ': ' + String(msg).slice(0, 80) };
  };
  try {
    const res = UrlFetchApp.fetch(SUPABASE_URL + '/auth/v1/admin/users', {
      method: 'post', contentType: 'application/json', muteHttpExceptions: true, headers: headers,
      payload: JSON.stringify({ email: email, password: ACADEMY_TEMP_PASSWORD, email_confirm: true,
                                app_metadata: { plan: plan },
                                user_metadata: { name: buyer.name || '', phone: buyer.phone || '' } })
    });
    const code = res.getResponseCode(), body = res.getContentText();
    if (code === 200 || code === 201) return { status: 'created', note: 'account created (' + plan + ')' };
    if (!(code === 422 || /already been registered|email_exists|already exists/i.test(body))) return fail(code, body);

    const user = findAcademyUser_(headers, email);
    if (!user) return { status: 'exists', note: 'account already existed' };
    const current = (user.app_metadata && user.app_metadata.plan) === 'course' ? 'course' : 'academy';
    if (plan === 'course' && current !== 'course') {
      const up = UrlFetchApp.fetch(SUPABASE_URL + '/auth/v1/admin/users/' + user.id, {
        method: 'put', contentType: 'application/json', muteHttpExceptions: true, headers: headers,
        payload: JSON.stringify({ app_metadata: Object.assign({}, user.app_metadata, { plan: 'course' }) })
      });
      if (up.getResponseCode() !== 200) return fail(up.getResponseCode(), up.getContentText());
      return { status: 'upgraded', note: 'account upgraded to course' };
    }
    return { status: 'exists', note: 'account already existed (' + current + ')' };
  } catch (e) {
    console.error(e);
    return { status: 'error', note: 'account ✗ ' + String(e.message).slice(0, 80) };
  }
}

/**
 * One-off: gives every buyer already in Payments a website login (password ACADEMY_TEMP_PASSWORD,
 * plan from their highest payment). Sends NO emails. Safe to run again: rows whose
 * "Website access sent" cell already mentions an account are skipped, and existing accounts
 * keep their password. Run from the TIC-AI menu or the editor.
 */
function createAccountsForPastBuyers() {
  if (!PropertiesService.getScriptProperties().getProperty('SUPABASE_SERVICE_KEY')) {
    const msg = 'Add Script property SUPABASE_SERVICE_KEY first (Project Settings → Script properties).';
    console.log(msg);
    return msg;
  }
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const sh = sheet_(PAYMENTS_SHEET, PAYMENT_HEADERS);
    if (sh.getLastRow() < 2) return 'No payments yet.';
    const rows = sh.getRange(2, 1, sh.getLastRow() - 1, PAYMENT_HEADERS.length).getValues();
    const people = {};   // email -> { buyer, plan, rows: [row numbers needing a stamp] }
    rows.forEach((r, i) => {
      if (String(r[COL.status - 1]).trim().toLowerCase() !== 'captured') return;
      const email = String(r[COL.email - 1] || '').trim().toLowerCase();
      if (!email) return;
      const p = people[email] || (people[email] = { buyer: { name: String(r[COL.name - 1] || ''), email: email,
                                    phone: String(r[COL.phone - 1] || '') }, plan: 'academy', rows: [], done: false });
      if (planForRow_(r) === 'course') p.plan = 'course';
      const cell = String(r[COL.access - 1] || '');
      if (/account (created|upgraded|already existed)/.test(cell)) p.done = true;
      else p.rows.push(i + 2);
    });
    const out = [];
    Object.keys(people).forEach(email => {
      const p = people[email];
      if (p.done && p.plan !== 'course') { out.push(email + ': skipped (account already handled)'); return; }
      if (!p.rows.length) { out.push(email + ': skipped'); return; }
      const res = ensureAcademyAccount_(p.buyer, p.plan);
      p.rows.forEach(rn => {
        const cell = sh.getRange(rn, COL.access);
        const prev = String(cell.getValue() || '');
        cell.setValue((prev ? prev + ' · ' : '') + res.note + ' (past buyer, no email)');
      });
      out.push(email + ': ' + res.note);
    });
    const summary = 'Website logins for past buyers (no emails sent):\n' + out.join('\n');
    console.log(summary);
    try { SpreadsheetApp.getUi().alert(summary); } catch (e) { /* run from the editor */ }
    return summary;
  } finally {
    lock.releaseLock();
  }
}

/** Looks a website user up by email (admin list, up to 10,000 users). */
function findAcademyUser_(headers, email) {
  for (let page = 1; page <= 50; page++) {
    const res = UrlFetchApp.fetch(SUPABASE_URL + '/auth/v1/admin/users?page=' + page + '&per_page=200',
      { headers: headers, muteHttpExceptions: true });
    if (res.getResponseCode() !== 200) return null;
    const users = (JSON.parse(res.getContentText()).users) || [];
    const hit = users.find(u => String(u.email || '').toLowerCase() === email);
    if (hit) return hit;
    if (users.length < 200) return null;
  }
  return null;
}


/* ================= "Paid ₹99" / "Paid ₹4999" tabs ================= */

// One tab per package. A row's package comes from planForRow_ (amount, or for a ₹1 test the
// Razorpay page it was paid on), so test payments show up in the right tab while Testing is ON.
const PAID_TABS = [
  { name: 'Paid ₹99', plan: 'academy' },
  { name: 'Paid ₹4999', plan: 'course' }
];
const PAID_TAB_HEADERS = ['Email', 'Name', 'WhatsApp / Phone', 'Last paid at', 'Payments', 'Latest payment ID', 'Website access sent'];

/** Rebuilds one tab per price from the Payments tab: one row per email, successful payments only. */
function syncPaidTabs_() {
  const ss = ss_();
  const pay = ss.getSheetByName(PAYMENTS_SHEET);
  const rows = pay && pay.getLastRow() > 1
    ? pay.getRange(2, 1, pay.getLastRow() - 1, PAYMENT_HEADERS.length).getValues() : [];
  // While Testing is ON, ₹1 test payments (made on the ₹99 link) are listed in the ₹99 tab too.
  // Turn Testing OFF and they drop out, leaving only real buyers.
  let testingOn = false, bs = 0;
  try { const s = settings_(); testingOn = String(s.testing).trim().toUpperCase() === 'ON'; bs = batchStart_(s); } catch (e) {}
  PAID_TABS.forEach(tab => {
    const byEmail = {};
    rows.forEach(r => {
      if (String(r[COL.status - 1]).trim().toLowerCase() !== 'captured' || planForRow_(r) !== tab.plan) return;
      if (!testingOn && Number(r[2]) === TEST_AMOUNT_PAISE / 100) return;   // ₹1 tests only while Testing is ON
      if (!inBatch_(r, bs)) return;                                          // earlier batches drop out
      const email = String(r[COL.email - 1] || '').trim().toLowerCase();
      const key = email || String(r[COL.phone - 1] || '');
      if (!key) return;
      const t = isDate_(r[0]) ? r[0].getTime() : 0;
      const cur = byEmail[key];
      if (!cur) byEmail[key] = { email: email, name: r[COL.name - 1], phone: r[COL.phone - 1], t: t, at: r[0], n: 1, pid: r[1], academy: r[COL.access - 1] };
      else {
        cur.n++;
        if (t >= cur.t) Object.assign(cur, { name: r[COL.name - 1] || cur.name, phone: r[COL.phone - 1] || cur.phone, t: t, at: r[0], pid: r[1] });
        if (!cur.academy || /same person/.test(cur.academy)) cur.academy = r[COL.access - 1] || cur.academy;
      }
    });
    const list = Object.keys(byEmail).map(k => byEmail[k]).sort((a, b) => b.t - a.t);
    let sh = ss.getSheetByName(tab.name);
    if (!sh) { sh = ss.insertSheet(tab.name); sh.setFrozenRows(1); }
    sh.clearContents();
    sh.getRange(1, 1, 1, PAID_TAB_HEADERS.length).setValues([PAID_TAB_HEADERS]).setFontWeight('bold');
    if (list.length) {
      sh.getRange(2, 1, list.length, PAID_TAB_HEADERS.length).setValues(list.map(x =>
        [x.email, x.name, x.phone, x.at, x.n, x.pid, x.academy]));
    }
  });
}

/* ================= WhatsApp (Meta Cloud API) ================= */

function waConfigured_() {
  const p = PropertiesService.getScriptProperties();
  return !!(p.getProperty('WA_TOKEN') && p.getProperty('WA_PHONE_NUMBER_ID'));
}

function waSend_(to, template, params) {
  const p = PropertiesService.getScriptProperties();
  const body = {
    messaging_product: 'whatsapp',
    to: to,
    type: 'template',
    template: {
      name: template,
      language: { code: p.getProperty('WA_TEMPLATE_LANG') || 'en' },
      components: [{ type: 'body', parameters: params.map(t => ({ type: 'text', text: waText_(t) })) }]
    }
  };
  try {
    const res = UrlFetchApp.fetch('https://graph.facebook.com/v21.0/' + p.getProperty('WA_PHONE_NUMBER_ID') + '/messages', {
      method: 'post', contentType: 'application/json', muteHttpExceptions: true,
      headers: { Authorization: 'Bearer ' + p.getProperty('WA_TOKEN') },
      payload: JSON.stringify(body)
    });
    if (res.getResponseCode() === 200) return { ok: true };
    let msg = res.getContentText();
    try { msg = JSON.parse(msg).error.message; } catch (e) {}
    return { ok: false, error: String(msg).slice(0, 120) };
  } catch (err) {
    return { ok: false, error: String(err.message).slice(0, 120) };
  }
}

/** WhatsApp template values can't be empty or contain newlines/tabs. */
function waText_(v) {
  const s = String(v == null ? '' : v).replace(/[\n\t]+/g, ' ').replace(/ {4,}/g, '   ').trim();
  return s || '-';
}

/** "+91 98765 43210", "09876543210", "9876543210" → "919876543210". */
function normalizePhone_(raw) {
  const d = String(raw || '').replace(/\D/g, '');
  if (d.length === 10) return '91' + d;
  if (d.length === 11 && d[0] === '0') return '91' + d.slice(1);
  if (d.length >= 11 && d.length <= 15) return d;
  return '';
}

/* ================= owner email ================= */

function notifyOwner_(p, name, email, phone, via) {
  const when = Utilities.formatDate(new Date(p.created_at * 1000), 'Asia/Kolkata', 'dd MMM yyyy, hh:mm a');
  const rows = [
    ['Name', name], ['Email', email], ['WhatsApp / Phone', phone],
    ['Amount', '₹' + (p.amount / 100)], ['Payment ID', p.id], ['Method', p.method],
    ['Paid at (IST)', when], ['Recorded via', via]
  ].map(r => '<tr><td style="padding:4px 12px 4px 0;color:#47576B">' + r[0] + '</td><td><b>' +
             escape_(r[1] || '-') + '</b></td></tr>').join('');
  MailApp.sendEmail({
    to: OWNER_EMAIL,
    subject: '✅ New ₹' + (p.amount / 100) + ' payment - ' + (name || email || phone || p.id),
    htmlBody: '<p>Razorpay confirmed a successful payment for the ' + WORKSHOP_NAME +
              '. The buyer\'s welcome email is on its way.</p>' +
              '<table>' + rows + '</table>' +
              '<p><a href="' + ss_().getUrl() + '">Open the sheet</a></p>'
  });
}

/* ================= helpers ================= */

function razorpay_(path) {
  const props = PropertiesService.getScriptProperties();
  const id = props.getProperty('RAZORPAY_KEY_ID');
  const secret = props.getProperty('RAZORPAY_KEY_SECRET');
  if (!id || !secret) throw new Error('Add RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET in Script properties.');
  const res = UrlFetchApp.fetch('https://api.razorpay.com' + path, {
    headers: { Authorization: 'Basic ' + Utilities.base64Encode(id + ':' + secret) },
    muteHttpExceptions: true
  });
  if (res.getResponseCode() !== 200) throw new Error('Razorpay ' + res.getResponseCode() + ': ' + res.getContentText());
  return JSON.parse(res.getContentText());
}

function hasKeys_() {
  const props = PropertiesService.getScriptProperties();
  return !!(props.getProperty('RAZORPAY_KEY_ID') && props.getProperty('RAZORPAY_KEY_SECRET'));
}

function ss_() {
  return SpreadsheetApp.openById(SHEET_ID);
}

/** Gets a tab, creating it (or extending its header row) as needed. */
function sheet_(name, headers) {
  const ss = ss_();
  let sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    sh.appendRow(headers);
    sh.setFrozenRows(1);
  } else if (sh.getLastColumn() < headers.length) {
    sh.getRange(1, 1, 1, headers.length).setValues([headers]);
  }
  sh.getRange(1, 1, 1, headers.length).setFontWeight('bold');
  return sh;
}

/** Reads the Settings tab into { date, live, community, feedback, ownerWa, enabled }. */
function settings_() {
  const sh = ensureSettings_();
  const byLabel = {};
  sh.getRange(2, 1, Math.max(sh.getLastRow() - 1, 1), 2).getValues().forEach(r => byLabel[r[0]] = r[1]);
  const out = {};
  Object.keys(SETTINGS).forEach(k => {
    const v = byLabel[SETTINGS[k][0]];
    out[k] = isDate_(v) ? v : String(v == null ? '' : v).trim();
    if (k === 'date') {
      // If Sheets turned the text into a date, read the time exactly as shown in the sheet, as IST.
      const txt = isDate_(v) ? Utilities.formatDate(v, ss_().getSpreadsheetTimeZone(), 'yyyy-MM-dd HH:mm') : out[k];
      out[k] = txt;
      if (!txt || txt === '2026-11-14 11:00') out[k] = SETTINGS.date[1];   // empty → the batch date in this file
    }
  });
  return out;
}

function ensureSettings_() {
  const ss = ss_();
  let sh = ss.getSheetByName(SETTINGS_SHEET);
  if (!sh) {
    sh = ss.insertSheet(SETTINGS_SHEET);
    sh.getRange(1, 1, 1, 2).setValues([['Setting', 'Value']]).setFontWeight('bold');
    sh.setFrozenRows(1);
    sh.getRange('B:B').setNumberFormat('@');   // keep dates/links as plain text
    sh.setColumnWidth(1, 380); sh.setColumnWidth(2, 420);
  }
  if (sh.getLastRow() > 1) {   // renamed setting: keep the value, update the label
    const labels = sh.getRange(2, 1, sh.getLastRow() - 1, 1).getValues();
    labels.forEach((r, i) => { if (r[0] === 'Live link (Zoom / Meet)') sh.getRange(i + 2, 1).setValue(SETTINGS.live[0]); });
  }
  const have = sh.getLastRow() > 1 ? sh.getRange(2, 1, sh.getLastRow() - 1, 1).getValues().map(r => r[0]) : [];
  Object.keys(SETTINGS).forEach(k => {
    if (have.indexOf(SETTINGS[k][0]) === -1) sh.appendRow(SETTINGS[k]);
  });
  return sh;
}

/** Workshop start from Settings; if that cell can't be read, the batch date in this file (never "now"). */
function workshopStart_(s) {
  const d = parseIST_(s.date);
  if (d) return d;
  console.error('Workshop date in Settings is not readable (' + s.date + '); using ' + SETTINGS.date[1] + ' IST.');
  return parseIST_(SETTINGS.date[1]);
}

function isDate_(v) {
  return Object.prototype.toString.call(v) === '[object Date]' && !isNaN(v.getTime());
}

/** Accepts a Date or "yyyy-mm-dd hh:mm" (read as India time). */
/** Start of the current batch (ms), from Settings; 0 = no cut-off. */
let CARRY_IDS_ = {};
function batchStart_(s) {
  CARRY_IDS_ = {};
  String(s.carry || '').split(/[\s,]+/).forEach(id => { if (/^pay_/.test(id)) CARRY_IDS_[id] = true; });
  const d = parseIST_(s.batch);
  return d ? d.getTime() : 0;
}

/** True when a Payments row belongs to the current batch (₹4999 course rows always count). */
function inBatch_(r, bs) {
  if (!bs || planForRow_(r) === 'course' || CARRY_IDS_[String(r[1] || '').trim()]) return true;
  return isDate_(r[0]) && r[0].getTime() >= bs;
}

function parseIST_(v) {
  if (isDate_(v)) return v;
  const m = String(v || '').match(/(\d{4})-(\d{1,2})-(\d{1,2})[ T]+(\d{1,2}):(\d{2})/);
  if (!m) return null;
  return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) - 330 * MIN);
}

/** Trim, cap length, and stop spreadsheet formula injection (=, +, -, @). */
function clean_(v) {
  let s = String(v == null ? '' : v).trim().slice(0, 300);
  if (/^[=+\-@]/.test(s)) s = "'" + s;
  return s;
}

function escape_(v) {
  return String(v).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

/* ================= health check: run this to see what's working ================= */

/**
 * Prints a plain-language status report in the Execution log. Changes nothing, sends nothing.
 * Never prints the Razorpay secret.
 */
function checkSetup() {
  const lines = [];
  const ok = (good, text) => lines.push((good ? '✅ ' : '❌ ') + text);
  const props = PropertiesService.getScriptProperties();

  try { ok(true, 'Sheet opens: ' + ss_().getName() + ' (timezone ' + ss_().getSpreadsheetTimeZone() + ')'); }
  catch (e) { ok(false, 'Cannot open the sheet: ' + e.message); }

  try { const s = settings_(); ok(true, 'Workshop date used in emails: ' + Utilities.formatDate(workshopStart_(s), 'Asia/Kolkata', "EEEE, d MMMM yyyy, h:mm a") + ' IST'); }
  catch (e) { ok(false, 'Settings tab: ' + e.message); }

  const id = props.getProperty('RAZORPAY_KEY_ID') || '';
  const secret = props.getProperty('RAZORPAY_KEY_SECRET') || '';
  ok(!!id, id ? 'RAZORPAY_KEY_ID is set (' + id.slice(0, 13) + '…)' : 'RAZORPAY_KEY_ID is missing in Script properties');
  ok(!!secret, secret ? 'RAZORPAY_KEY_SECRET is set (hidden)' : 'RAZORPAY_KEY_SECRET is missing in Script properties');
  if (id && !/^rzp_(live|test)_/.test(id)) ok(false, 'RAZORPAY_KEY_ID should start with rzp_live_ (check for spaces)');
  if (id.startsWith('rzp_test_')) ok(false, 'This is a TEST key: real (live) payments will not be seen. Use the rzp_live_ key.');

  if (id && secret) {
    try {
      const res = razorpay_('/v1/payments?count=100&from=' + (Math.floor(Date.now() / 1000) - 7 * 24 * 3600));
      const items = res.items || [];
      const good = items.filter(p => p.status === 'captured' && isRecordedAmount_(p.amount));
      ok(true, 'Razorpay connection works. Last 7 days: ' + items.length + ' payments, ' + good.length + ' successful ₹99 / ₹199');
      good.slice(0, 10).forEach(p => lines.push('     • ' + p.id + '  ' + (p.email || '') + '  ' + (p.contact || '') + '  ' +
        Utilities.formatDate(new Date(p.created_at * 1000), 'Asia/Kolkata', 'dd MMM HH:mm') + ' IST'));
    } catch (e) {
      ok(false, 'Razorpay refused the keys: ' + String(e.message).slice(0, 160) + '  (401 = wrong ID/secret pair)');
    }
  }

  const triggers = ScriptApp.getProjectTriggers().map(t => t.getHandlerFunction());
  ok(triggers.indexOf('tick') !== -1, 'Timer: ' + (triggers.length ? triggers.join(', ') : 'none — run setup once'));
  const last = props.getProperty('LAST_RAZORPAY_CHECK');
  lines.push('ℹ️ Last Razorpay check: ' + (last ? Utilities.formatDate(new Date(Number(last) * 1000), 'Asia/Kolkata', 'dd MMM HH:mm') + ' IST' : 'never'));
  lines.push('ℹ️ Emails left today: ' + MailApp.getRemainingDailyQuota());

  console.log(lines.join('\n'));
  return lines.join('\n');
}

/* ================= one-time setup: run this from the editor ================= */

function setup() {
  if (ss_().getSpreadsheetTimeZone() !== 'Asia/Kolkata') switchSheetToIST_();
  const first = ss_().getSheets()[0];
  if (!ss_().getSheetByName(LEADS_SHEET) && first.getRange('A1').getValue() === LEAD_HEADERS[0]) {
    first.setName(LEADS_SHEET).setFrozenRows(1);
  }
  sheet_(LEADS_SHEET, LEAD_HEADERS);
  sheet_(PAYMENTS_SHEET, PAYMENT_HEADERS);
  ensureSettings_();

  // One 1-minute timer that checks payments (and every 5 minutes sends due messages).
  installMinuteTimer_();
  PropertiesService.getScriptProperties().setProperty('DONE_TICK_1MIN', new Date().toISOString());

  const notes = [];
  if (hasKeys_()) { razorpay_('/v1/payments?count=1'); notes.push('Razorpay keys OK'); }
  else notes.push('NO Razorpay keys — payments cannot be confirmed, nothing will be recorded');
  notes.push(waConfigured_() ? 'WhatsApp ON' : 'WhatsApp off (add WA_TOKEN + WA_PHONE_NUMBER_ID)');
  console.log('Setup done: tabs ready, 1-minute timer installed, ' + notes.join(', ') + '.');
  MailApp.sendEmail(OWNER_EMAIL, 'TIC-AI sheet connected ✅',
    'Your workshop sheet is connected (' + notes.join(', ') + '): ' + ss_().getUrl());
}

/**
 * One email per ₹4999 (TICAI Mastermind) buyer with the Mastermind WhatsApp announcements
 * community link. New ₹4999 buyers already get it in their course email; this is for people who
 * paid before the community existed. Each email address is sent to once (safe to run again).
 * Run from the TIC-AI menu in the sheet, or from the editor.
 */
function sendMastermindCommunityToAll() {
  const s = settings_();
  const start = workshopStart_(s);
  const props = PropertiesService.getScriptProperties();
  const sh = sheet_(PAYMENTS_SHEET, PAYMENT_HEADERS);
  if (sh.getLastRow() < 2) return 'No buyers yet.';
  const seen = {}, out = [];
  sh.getRange(2, 1, sh.getLastRow() - 1, PAYMENT_HEADERS.length).getValues().forEach(r => {
    if (String(r[COL.status - 1]).trim().toLowerCase() !== 'captured' || planForRow_(r) !== 'course') return;
    const buyer = { name: String(r[COL.name - 1] || ''), email: String(r[COL.email - 1] || '').trim(),
                    phone: String(r[COL.phone - 1] || '') };
    const key = buyer.email.toLowerCase();
    if (!key || seen[key]) return;
    seen[key] = true;
    if (props.getProperty('MM_COMMUNITY_' + key)) { out.push(buyer.email + ': already sent'); return; }
    if (MailApp.getRemainingDailyQuota() < 1) { out.push(buyer.email + ': email quota used up, run again tomorrow'); return; }
    const res = sendStage_('mmcommunity', buyer, s, start);
    props.setProperty('MM_COMMUNITY_' + key, new Date().toISOString());
    out.push(buyer.email + ': ' + res);
  });
  const msg = out.join('\n') || 'No ₹4999 buyers found.';
  console.log(msg);
  try { SpreadsheetApp.getUi().alert(msg); } catch (e) { /* run from the editor */ }
  return msg;
}
