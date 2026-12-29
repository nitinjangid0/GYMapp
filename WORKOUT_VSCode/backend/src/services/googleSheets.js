/**
 * Syncs a member record (or full member list) to Google Sheets.
 * Supports Google Apps Script Web App Webhook URL (GOOGLE_SHEETS_WEBHOOK_URL)
 * so owners can inspect every registered member in real time.
 */

export async function syncMemberToGoogleSheet(memberPayload) {
  const webhookUrl = process.env.GOOGLE_SHEETS_WEBHOOK_URL;
  if (!webhookUrl) {
    return { skipped: true, reason: 'GOOGLE_SHEETS_WEBHOOK_URL not configured' };
  }

  try {
    const res = await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'upsert_member',
        member: memberPayload,
      }),
    });
    const text = await res.text();
    return { ok: res.ok, response: text };
  } catch (err) {
    console.error('[GoogleSheets Sync Error]', err.message);
    return { ok: false, error: err.message };
  }
}

export async function syncAllMembersToGoogleSheet(members) {
  const webhookUrl = process.env.GOOGLE_SHEETS_WEBHOOK_URL;
  if (!webhookUrl) {
    return { skipped: true, reason: 'GOOGLE_SHEETS_WEBHOOK_URL not configured' };
  }

  const res = await fetch(webhookUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'sync_all', members }),
  });
  const text = await res.text();
  return { ok: res.ok, response: text };
}
