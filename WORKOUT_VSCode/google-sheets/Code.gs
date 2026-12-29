/**
 * WORKOUT Gym — PRIVATE Write-Only Google Sheets Sync Script
 *
 * PRIVACY:
 * - Only the Google Sheet OWNER can open/read the Sheet.
 * - doGet() returns NO member data (write-only drop box).
 * - Execute as: Me | Who has access: Anyone (lets app POST new rows securely).
 */

const SHEET_NAME = 'Members';
const HEADERS = [
  'Member ID',
  'Full Name',
  'Phone Number',
  'Email Address',
  'Complete Address',
  'Age',
  'Registration Date',
  'Start Date',
  'End Date',
  'Duration (Months)',
  'Payment Method',
  'Payment Amount (INR)',
  'Payment Status',
  'Membership Status',
  'WhatsApp Consent',
  'Source',
  'Last Updated'
];

function getOrCreateSheet() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = ss.getSheetByName(SHEET_NAME) || ss.insertSheet(SHEET_NAME);
  if (sheet.getLastRow() === 0) {
    sheet.appendRow(HEADERS);
    sheet.getRange(1, 1, 1, HEADERS.length).setFontWeight('bold');
    sheet.setFrozenRows(1);
  }
  return sheet;
}

function upsertMemberRow(sheet, m) {
  const data = sheet.getDataRange().getValues();
  const row = [
    m.code || '',
    m.fullName || '',
    m.phone || '',
    m.email || '',
    m.address || '',
    m.age || '',
    m.registrationDate || '',
    m.startDate || '',
    m.endDate || '',
    m.durationMonths || '',
    m.paymentMethod || '',
    m.amount || '',
    m.paymentStatus || '',
    m.membershipStatus || '',
    m.whatsappConsent ? 'Yes' : 'No',
    m.source || 'App',
    new Date().toISOString()
  ];

  for (let i = 1; i < data.length; i++) {
    if (String(data[i][0]).trim() === String(m.code).trim()) {
      sheet.getRange(i + 1, 1, 1, HEADERS.length).setValues([row]);
      return 'updated';
    }
  }
  sheet.appendRow(row);
  return 'inserted';
}

function doPost(e) {
  try {
    const payload = JSON.parse(e.postData.contents || '{}');
    const sheet = getOrCreateSheet();

    if (payload.action === 'sync_all' && Array.isArray(payload.members)) {
      payload.members.forEach(function(m) { upsertMemberRow(sheet, m); });
      return ContentService.createTextOutput(JSON.stringify({ ok: true })).setMimeType(ContentService.MimeType.JSON);
    }

    if (payload.member) {
      upsertMemberRow(sheet, payload.member);
      return ContentService.createTextOutput(JSON.stringify({ ok: true })).setMimeType(ContentService.MimeType.JSON);
    }

    return ContentService.createTextOutput(JSON.stringify({ ok: false, error: 'Missing member data' })).setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return ContentService.createTextOutput(JSON.stringify({ ok: false, error: String(err) })).setMimeType(ContentService.MimeType.JSON);
  }
}

// Intentionally returns NO member data so nobody else can read your Sheet
function doGet() {
  return ContentService.createTextOutput(JSON.stringify({ ok: true, status: 'Private write-only endpoint' })).setMimeType(ContentService.MimeType.JSON);
}
