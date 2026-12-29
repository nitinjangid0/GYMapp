import crypto from 'crypto';
import Razorpay from 'razorpay';

function getClient() {
  if (!process.env.RAZORPAY_KEY_ID || !process.env.RAZORPAY_KEY_SECRET) {
    return null;
  }
  return new Razorpay({
    key_id: process.env.RAZORPAY_KEY_ID,
    key_secret: process.env.RAZORPAY_KEY_SECRET,
  });
}

export async function createRenewalPaymentLink({ member, amountInr, description, referenceId }) {
  const client = getClient();
  if (!client) {
    throw new Error('Razorpay credentials are not configured in environment variables.');
  }

  return client.paymentLink.create({
    amount: Math.round(Number(amountInr) * 100), // paise
    currency: 'INR',
    accept_partial: false,
    reference_id: referenceId,
    description,
    customer: {
      name: member.fullName,
      email: member.email,
      contact: member.phone,
    },
    notify: { sms: false, email: false },
    reminder_enable: false,
    callback_url: `${process.env.FRONTEND_URL || 'http://localhost:5173'}/payment-status`,
    callback_method: 'get',
  });
}

export function verifyWebhookSignature(rawBody, signatureHeader) {
  const secret = process.env.RAZORPAY_WEBHOOK_SECRET;
  if (!secret || !signatureHeader) return false;
  const expected = crypto
    .createHmac('sha256', secret)
    .update(rawBody)
    .digest('hex');
  return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(signatureHeader));
}
