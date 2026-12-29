import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { prisma, generateMemberCode, generateReceiptNo, addMonths } from './lib/prisma.js';
import { requireAuth, requireRole } from './middleware/auth.js';
import { sendTemplateMessage, retryWhatsAppMessage } from './services/whatsapp.js';
import { createRenewalPaymentLink, verifyWebhookSignature } from './services/razorpay.js';
import { startExpiryScheduler, runDailyExpiryCheck } from './jobs/expiryScheduler.js';

const app = express();
const PORT = process.env.PORT || 4000;

app.use(helmet());
app.use(cors({ origin: process.env.FRONTEND_URL || '*', credentials: true }));

// Razorpay webhook requires raw body for HMAC-SHA256 verification
app.post('/api/webhooks/razorpay', express.raw({ type: 'application/json' }), async (req, res) => {
  try {
    const signature = req.headers['x-razorpay-signature'];
    const isValid = verifyWebhookSignature(req.body, signature);
    if (!isValid) {
      return res.status(400).json({ error: 'Invalid webhook signature' });
    }

    const event = JSON.parse(req.body.toString('utf8'));
    if (event.event === 'payment_link.paid' || event.event === 'payment.captured') {
      const entity = event.payload?.payment_link?.entity || event.payload?.payment?.entity;
      const paymentId = entity?.id;
      const linkId = event.payload?.payment_link?.entity?.id;

      const payment = await prisma.payment.findFirst({
        where: linkId ? { razorpayLinkId: linkId } : { transactionId: paymentId },
        include: { member: true, membership: true },
      });

      if (payment && payment.status !== 'SUCCESS') {
        await prisma.$transaction(async (tx) => {
          await tx.payment.update({
            where: { id: payment.id },
            data: { status: 'SUCCESS', transactionId: paymentId, paidAt: new Date() },
          });
          if (payment.membershipId) {
            await tx.membership.update({
              where: { id: payment.membershipId },
              data: { status: 'ACTIVE' },
            });
          }
          await tx.notification.create({
            data: {
              memberId: payment.memberId,
              type: 'PAYMENT_SUCCESS',
              title: `Online Payment Verified: ${payment.member.fullName}`,
              message: `₹${payment.amountInr} verified via Razorpay webhook (${paymentId}).`,
            },
          });
        });

        await sendTemplateMessage({
          memberId: payment.memberId,
          recipientPhone: payment.member.phone,
          templateName: 'workout_payment_confirmation',
          messageType: 'PAYMENT_SUCCESS',
          parameters: [payment.member.fullName, payment.amountInr, payment.receiptNo],
          requireConsent: true,
        });
      }
    }

    return res.json({ received: true });
  } catch (err) {
    console.error('[Webhook Error]', err);
    return res.status(500).json({ error: 'Webhook processing error' });
  }
});

app.use(express.json({ limit: '1mb' }));

const apiLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 300 });
const publicRegLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 25 });
app.use('/api/', apiLimiter);

// Health check
app.get('/api/health', (_req, res) => {
  res.json({
    status: 'ok',
    service: 'workout-gym-api',
    integrations: {
      whatsappConfigured: Boolean(process.env.WHATSAPP_PHONE_NUMBER_ID && process.env.WHATSAPP_ACCESS_TOKEN),
      razorpayConfigured: Boolean(process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET),
    },
  });
});

// Public plans for QR registration form
app.get('/api/public/plans', async (_req, res) => {
  const plans = await prisma.membershipPlan.findMany({ where: { isActive: true }, orderBy: { durationMonths: 'asc' } });
  const settings = await prisma.gymSetting.findUnique({
    where: { id: 'default' },
    select: { gymName: true, gymAddress: true, gymContactNumber: true, gymLogoUrl: true },
  });
  res.json({ plans, gym: settings });
});

const registrationSchema = z.object({
  fullName: z.string().min(2).max(120),
  address: z.string().min(5).max(300),
  email: z.string().email(),
  phone: z.string().min(8).max(20),
  age: z.coerce.number().int().min(12).max(100),
  registrationDate: z.string().optional(),
  startDate: z.string(),
  durationMonths: z.coerce.number().refine((v) => [1, 3, 6, 12].includes(v)),
  paymentMethod: z.enum(['CASH', 'UPI', 'CARD', 'ONLINE_LINK']),
  paymentAmount: z.coerce.number().int().positive(),
  whatsappConsent: z.boolean().default(false),
});

// Public QR Registration endpoint (no account required)
app.post('/api/public/register', publicRegLimiter, async (req, res) => {
  try {
    const parsed = registrationSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
    }
    const data = parsed.data;
    const normalizedEmail = data.email.trim().toLowerCase();
    const normalizedPhone = data.phone.trim();

    const duplicate = await prisma.member.findFirst({
      where: { OR: [{ email: normalizedEmail }, { phone: normalizedPhone }] },
    });
    if (duplicate) {
      return res.status(409).json({ error: 'A member with this email or phone number is already registered.' });
    }

    const plan = await prisma.membershipPlan.findUnique({ where: { durationMonths: data.durationMonths } });
    if (!plan) return res.status(400).json({ error: 'Selected membership plan not found.' });

    const startDate = new Date(data.startDate);
    const endDate = addMonths(startDate, data.durationMonths);
    const memberCode = await generateMemberCode();
    const receiptNo = generateReceiptNo();

    const result = await prisma.$transaction(async (tx) => {
      const member = await tx.member.create({
        data: {
          memberCode,
          fullName: data.fullName.trim(),
          address: data.address.trim(),
          email: normalizedEmail,
          phone: normalizedPhone,
          age: data.age,
          registrationDate: data.registrationDate ? new Date(data.registrationDate) : new Date(),
          whatsappConsent: data.whatsappConsent,
          consentAt: data.whatsappConsent ? new Date() : null,
        },
      });

      const membership = await tx.membership.create({
        data: {
          memberId: member.id,
          planId: plan.id,
          planName: plan.name,
          durationMonths: data.durationMonths,
          startDate,
          endDate,
          amountInr: data.paymentAmount,
          status: data.paymentMethod === 'ONLINE_LINK' ? 'PAYMENT_PENDING' : 'ACTIVE',
          isCurrent: true,
        },
      });

      const payment = await tx.payment.create({
        data: {
          receiptNo,
          memberId: member.id,
          membershipId: membership.id,
          amountInr: data.paymentAmount,
          method: data.paymentMethod,
          status: 'PENDING', // Confirmed by owner for Cash/UPI/Card or via webhook for Online Link
        },
      });

      await tx.notification.create({
        data: {
          memberId: member.id,
          type: 'NEW_REGISTRATION',
          title: `New Member Registered: ${member.fullName}`,
          message: `${member.memberCode} • ${plan.durationMonths} Month(s) • ₹${data.paymentAmount} (${data.paymentMethod})`,
        },
      });

      return { member, membership, payment };
    });

    // Trigger owner WhatsApp notification via official Cloud API
    const ownerPhone = process.env.OWNER_WHATSAPP_NUMBER;
    if (ownerPhone) {
      await sendTemplateMessage({
        memberId: result.member.id,
        recipientPhone: ownerPhone,
        templateName: 'workout_new_member_owner',
        messageType: 'REGISTRATION_OWNER',
        parameters: [
          result.member.fullName,
          result.member.phone,
          `${data.durationMonths} Month(s)`,
          startDate.toISOString().split('T')[0],
          endDate.toISOString().split('T')[0],
          data.paymentMethod,
          data.paymentAmount,
        ],
        requireConsent: false,
      });
    }

    return res.status(201).json({
      message: 'Registration successful!',
      memberCode: result.member.memberCode,
      startDate: result.membership.startDate,
      endDate: result.membership.endDate,
      receiptNo: result.payment.receiptNo,
    });
  } catch (err) {
    console.error('[Public Register Error]', err);
    return res.status(500).json({ error: 'Registration failed. Please try again.' });
  }
});

// Admin Login
app.post('/api/auth/login', async (req, res) => {
  const { email, password } = req.body || {};
  if (!email || !password) return res.status(400).json({ error: 'Email and password required' });

  const admin = await prisma.admin.findUnique({ where: { email: String(email).toLowerCase().trim() } });
  if (!admin || !admin.isActive) return res.status(401).json({ error: 'Invalid credentials' });

  const ok = await bcrypt.compare(String(password), admin.passwordHash);
  if (!ok) return res.status(401).json({ error: 'Invalid credentials' });

  await prisma.admin.update({ where: { id: admin.id }, data: { lastLoginAt: new Date() } });

  const token = jwt.sign(
    { id: admin.id, email: admin.email, name: admin.name, role: admin.role },
    process.env.JWT_SECRET,
    { expiresIn: process.env.JWT_EXPIRES_IN || '12h' }
  );

  return res.json({
    token,
    admin: { id: admin.id, name: admin.name, email: admin.email, role: admin.role },
  });
});

// Protected routes below
app.use('/api', requireAuth);

app.get('/api/members', async (req, res) => {
  const { search = '', status = 'all', page = 1, limit = 50 } = req.query;
  const skip = (Number(page) - 1) * Number(limit);

  const where = {
    isDeleted: false,
    ...(search
      ? {
          OR: [
            { fullName: { contains: String(search), mode: 'insensitive' } },
            { phone: { contains: String(search) } },
            { memberCode: { contains: String(search), mode: 'insensitive' } },
          ],
        }
      : {}),
  };

  const [members, total] = await Promise.all([
    prisma.member.findMany({
      where,
      include: {
        memberships: { orderBy: { createdAt: 'desc' } },
        payments: { orderBy: { createdAt: 'desc' } },
      },
      orderBy: { createdAt: 'desc' },
      skip,
      take: Number(limit),
    }),
    prisma.member.count({ where }),
  ]);

  const filtered =
    status === 'all'
      ? members
      : members.filter((m) => m.memberships.find((ms) => ms.isCurrent)?.status === status);

  res.json({ members: filtered, total, page: Number(page) });
});

app.post('/api/members/:id/renew', async (req, res) => {
  const { durationMonths, amountInr, method = 'CASH', markPaid = false } = req.body;
  const member = await prisma.member.findUnique({
    where: { id: req.params.id },
    include: { memberships: { where: { isCurrent: true } } },
  });
  if (!member) return res.status(404).json({ error: 'Member not found' });

  const plan = await prisma.membershipPlan.findUnique({ where: { durationMonths: Number(durationMonths) } });
  if (!plan) return res.status(400).json({ error: 'Plan not found' });

  const current = member.memberships[0];
  const baseDate = current && current.endDate > new Date() ? current.endDate : new Date();
  const newEndDate = addMonths(baseDate, plan.durationMonths);
  const receiptNo = generateReceiptNo();

  const result = await prisma.$transaction(async (tx) => {
    if (current) {
      await tx.membership.update({
        where: { id: current.id },
        data: { isCurrent: false, status: 'RENEWED' },
      });
    }

    const membership = await tx.membership.create({
      data: {
        memberId: member.id,
        planId: plan.id,
        planName: plan.name,
        durationMonths: plan.durationMonths,
        startDate: baseDate,
        endDate: newEndDate,
        amountInr: Number(amountInr || plan.priceInr),
        status: markPaid ? 'ACTIVE' : 'PAYMENT_PENDING',
        isCurrent: true,
        renewedFromId: current?.id || null,
      },
    });

    const payment = await tx.payment.create({
      data: {
        receiptNo,
        memberId: member.id,
        membershipId: membership.id,
        amountInr: Number(amountInr || plan.priceInr),
        method,
        status: markPaid ? 'SUCCESS' : 'PENDING',
        paidAt: markPaid ? new Date() : null,
        confirmedByAdminId: markPaid ? req.admin.id : null,
      },
    });

    await tx.notification.create({
      data: {
        memberId: member.id,
        type: 'RENEWAL',
        title: `Membership Renewed: ${member.fullName}`,
        message: `Extended ${plan.durationMonths} month(s) until ${newEndDate.toISOString().split('T')[0]}.`,
      },
    });

    return { membership, payment };
  });

  if (markPaid) {
    await sendTemplateMessage({
      memberId: member.id,
      recipientPhone: member.phone,
      templateName: 'workout_payment_confirmation',
      messageType: 'RENEWAL',
      parameters: [member.fullName, result.payment.amountInr, result.payment.receiptNo],
      requireConsent: true,
    });
  }

  res.status(201).json(result);
});

app.post('/api/payments/:id/confirm-cash', async (req, res) => {
  const payment = await prisma.payment.findUnique({
    where: { id: req.params.id },
    include: { member: true },
  });
  if (!payment) return res.status(404).json({ error: 'Payment not found' });

  const updated = await prisma.$transaction(async (tx) => {
    const p = await tx.payment.update({
      where: { id: payment.id },
      data: { status: 'SUCCESS', paidAt: new Date(), confirmedByAdminId: req.admin.id },
    });
    if (payment.membershipId) {
      await tx.membership.update({ where: { id: payment.membershipId }, data: { status: 'ACTIVE' } });
    }
    return p;
  });

  await sendTemplateMessage({
    memberId: payment.memberId,
    recipientPhone: payment.member.phone,
    templateName: 'workout_payment_confirmation',
    messageType: 'PAYMENT_SUCCESS',
    parameters: [payment.member.fullName, payment.amountInr, payment.receiptNo],
    requireConsent: true,
  });

  res.json(updated);
});

app.post('/api/payments/razorpay-link', async (req, res) => {
  try {
    const { memberId, membershipId, amountInr, description } = req.body;
    const member = await prisma.member.findUnique({ where: { id: memberId } });
    if (!member) return res.status(404).json({ error: 'Member not found' });

    const receiptNo = generateReceiptNo();
    const link = await createRenewalPaymentLink({
      member,
      amountInr,
      description: description || `WORKOUT Gym Membership Renewal (${member.memberCode})`,
      referenceId: receiptNo,
    });

    const payment = await prisma.payment.create({
      data: {
        receiptNo,
        memberId: member.id,
        membershipId: membershipId || null,
        amountInr: Number(amountInr),
        method: 'ONLINE_LINK',
        status: 'PENDING',
        razorpayLinkId: link.id,
        razorpayPaymentLink: link.short_url,
      },
    });

    res.status(201).json({ payment, shortUrl: link.short_url });
  } catch (err) {
    res.status(503).json({ error: err.message });
  }
});

app.post('/api/whatsapp/messages/:id/retry', requireRole('OWNER'), async (req, res) => {
  try {
    const updated = await retryWhatsAppMessage(req.params.id);
    res.json(updated);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/automation/run-expiry-check', requireRole('OWNER'), async (_req, res) => {
  const summary = await runDailyExpiryCheck();
  res.json(summary);
});

app.get('/api/notifications', async (_req, res) => {
  const notifications = await prisma.notification.findMany({ orderBy: { createdAt: 'desc' }, take: 100 });
  res.json({ notifications });
});

app.get('/api/settings', async (_req, res) => {
  const [settings, plans] = await Promise.all([
    prisma.gymSetting.findUnique({ where: { id: 'default' } }),
    prisma.membershipPlan.findMany({ orderBy: { durationMonths: 'asc' } }),
  ]);
  res.json({ settings, plans });
});

app.listen(PORT, () => {
  console.log(`WORKOUT API running on port ${PORT}`);
  startExpiryScheduler();
});
