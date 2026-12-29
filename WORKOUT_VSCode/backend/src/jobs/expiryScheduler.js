import cron from 'node-cron';
import { prisma } from '../lib/prisma.js';
import { sendTemplateMessage } from '../services/whatsapp.js';

function daysBetween(a, b) {
  const msPerDay = 1000 * 60 * 60 * 24;
  const utcA = Date.UTC(a.getFullYear(), a.getMonth(), a.getDate());
  const utcB = Date.UTC(b.getFullYear(), b.getMonth(), b.getDate());
  return Math.round((utcB - utcA) / msPerDay);
}

export async function runDailyExpiryCheck() {
  const today = new Date();
  const memberships = await prisma.membership.findMany({
    where: { isCurrent: true, status: { in: ['ACTIVE', 'EXPIRING_SOON'] } },
    include: { member: true },
  });

  const summary = { checked: memberships.length, alerted7d: 0, reminded3d: 0, expiredToday: 0, markedExpired: 0 };

  for (const ms of memberships) {
    const remaining = daysBetween(today, ms.endDate);
    const expiryLabel = ms.endDate.toISOString().split('T')[0];

    // 7 days before expiry -> Owner dashboard notification
    if (remaining === 7) {
      const dedupeKey = `7d-${ms.id}-${expiryLabel}`;
      await prisma.notification.upsert({
        where: { dedupeKey },
        update: {},
        create: {
          memberId: ms.memberId,
          type: 'UPCOMING_EXPIRY_7D',
          title: `Expiring in 7 days: ${ms.member.fullName}`,
          message: `${ms.member.memberCode} expires on ${expiryLabel}.`,
          dedupeKey,
        },
      });
      summary.alerted7d++;
    }

    // 3 days before expiry -> Mark Expiring Soon + Send WhatsApp reminder
    if (remaining === 3) {
      await prisma.membership.update({ where: { id: ms.id }, data: { status: 'EXPIRING_SOON' } });
      await sendTemplateMessage({
        memberId: ms.memberId,
        recipientPhone: ms.member.phone,
        templateName: 'workout_expiry_reminder_3d',
        messageType: 'EXPIRY_3D',
        parameters: [ms.member.fullName, expiryLabel, `${process.env.FRONTEND_URL || ''}/renew/${ms.id}`],
        dedupeKey: `wa-3d-${ms.id}-${expiryLabel}`,
        requireConsent: true,
      });
      summary.reminded3d++;
    }

    // Expiry day -> Send WhatsApp expiry notification
    if (remaining === 0) {
      await sendTemplateMessage({
        memberId: ms.memberId,
        recipientPhone: ms.member.phone,
        templateName: 'workout_membership_expired',
        messageType: 'EXPIRED',
        parameters: [ms.member.fullName, expiryLabel],
        dedupeKey: `wa-exp-${ms.id}-${expiryLabel}`,
        requireConsent: true,
      });
      summary.expiredToday++;
    }

    // After expiry -> Mark status as Expired + Owner notification
    if (remaining < 0) {
      await prisma.membership.update({ where: { id: ms.id }, data: { status: 'EXPIRED' } });
      const dedupeKey = `expired-${ms.id}-${expiryLabel}`;
      await prisma.notification.upsert({
        where: { dedupeKey },
        update: {},
        create: {
          memberId: ms.memberId,
          type: 'MEMBERSHIP_EXPIRED',
          title: `Membership Expired: ${ms.member.fullName}`,
          message: `${ms.member.memberCode} expired on ${expiryLabel}.`,
          dedupeKey,
        },
      });
      summary.markedExpired++;
    }
  }

  return summary;
}

export function startExpiryScheduler() {
  const schedule = process.env.EXPIRY_CRON_SCHEDULE || '0 9 * * *';
  const tz = process.env.TZ || 'Asia/Kolkata';
  cron.schedule(schedule, async () => {
    try {
      const result = await runDailyExpiryCheck();
      console.log('[ExpiryScheduler]', result);
    } catch (err) {
      console.error('[ExpiryScheduler Error]', err);
    }
  }, { timezone: tz });
}
