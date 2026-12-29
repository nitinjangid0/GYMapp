import { prisma } from '../lib/prisma.js';

const GRAPH_VERSION = process.env.WHATSAPP_GRAPH_VERSION || 'v21.0';

function normalizePhone(phone) {
  return String(phone || '').replace(/\D/g, '');
}

/**
 * Sends an approved template message via the official Meta WhatsApp Business Cloud API.
 * Enforces opt-in check for member notifications and deduplication via dedupeKey.
 */
export async function sendTemplateMessage({
  memberId = null,
  recipientPhone,
  templateName,
  messageType,
  parameters = [],
  dedupeKey = null,
  requireConsent = true,
}) {
  const to = normalizePhone(recipientPhone);
  if (!to) {
    throw new Error('Missing recipient phone number');
  }

  if (dedupeKey) {
    const existing = await prisma.whatsAppMessage.findUnique({ where: { dedupeKey } });
    if (existing && (existing.status === 'SENT' || existing.status === 'DELIVERED')) {
      return { skipped: true, reason: 'already_sent', record: existing };
    }
  }

  if (requireConsent && memberId) {
    const member = await prisma.member.findUnique({ where: { id: memberId }, select: { whatsappConsent: true } });
    if (!member?.whatsappConsent) {
      return { skipped: true, reason: 'no_whatsapp_consent' };
    }
  }

  const payload = {
    messaging_product: 'whatsapp',
    to,
    type: 'template',
    template: {
      name: templateName,
      language: { code: 'en' },
      components: [
        {
          type: 'body',
          parameters: parameters.map((text) => ({ type: 'text', text: String(text) })),
        },
      ],
    },
  };

  const log = await prisma.whatsAppMessage.create({
    data: {
      memberId,
      recipientPhone: to,
      templateName,
      messageType,
      payloadJson: payload,
      status: 'QUEUED',
      dedupeKey,
    },
  });

  const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID;
  const accessToken = process.env.WHATSAPP_ACCESS_TOKEN;

  if (!phoneNumberId || !accessToken) {
    return prisma.whatsAppMessage.update({
      where: { id: log.id },
      data: {
        status: 'FAILED',
        errorMessage: 'WhatsApp Cloud API credentials not configured in environment variables.',
      },
    });
  }

  try {
    const url = `https://graph.facebook.com/${GRAPH_VERSION}/${phoneNumberId}/messages`;
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });

    const data = await response.json();
    if (!response.ok) {
      throw new Error(data?.error?.message || `HTTP ${response.status}`);
    }

    return prisma.whatsAppMessage.update({
      where: { id: log.id },
      data: {
        status: 'SENT',
        whatsappMessageId: data?.messages?.[0]?.id || null,
        sentAt: new Date(),
      },
    });
  } catch (err) {
    return prisma.whatsAppMessage.update({
      where: { id: log.id },
      data: {
        status: 'FAILED',
        errorMessage: err.message,
        retryCount: { increment: 1 },
      },
    });
  }
}

export async function retryWhatsAppMessage(messageId) {
  const existing = await prisma.whatsAppMessage.findUnique({ where: { id: messageId } });
  if (!existing) throw new Error('Message not found');
  const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID;
  const accessToken = process.env.WHATSAPP_ACCESS_TOKEN;
  if (!phoneNumberId || !accessToken) {
    throw new Error('WhatsApp Cloud API credentials not configured.');
  }

  const url = `https://graph.facebook.com/${GRAPH_VERSION}/${phoneNumberId}/messages`;
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(existing.payloadJson),
  });
  const data = await response.json();
  if (!response.ok) {
    return prisma.whatsAppMessage.update({
      where: { id: existing.id },
      data: { status: 'FAILED', errorMessage: data?.error?.message || 'Retry failed', retryCount: { increment: 1 } },
    });
  }
  return prisma.whatsAppMessage.update({
    where: { id: existing.id },
    data: {
      status: 'SENT',
      whatsappMessageId: data?.messages?.[0]?.id || null,
      errorMessage: null,
      sentAt: new Date(),
      retryCount: { increment: 1 },
    },
  });
}
