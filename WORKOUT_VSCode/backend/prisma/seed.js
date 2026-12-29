import { PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';

const prisma = new PrismaClient();

async function main() {
  const defaultPlans = [
    { name: 'Monthly Starter', durationMonths: 1, durationDays: 30, priceInr: 1500, description: 'Full gym access for 30 days' },
    { name: 'Quarterly Fit', durationMonths: 3, durationDays: 90, priceInr: 4000, description: '3 months access + 1 free trainer session' },
    { name: 'Half-Yearly Pro', durationMonths: 6, durationDays: 180, priceInr: 7200, description: '6 months access + diet plan' },
    { name: 'Annual Elite', durationMonths: 12, durationDays: 365, priceInr: 12999, description: '12 months unlimited access + priority support' },
  ];

  for (const plan of defaultPlans) {
    await prisma.membershipPlan.upsert({
      where: { durationMonths: plan.durationMonths },
      update: {},
      create: plan,
    });
  }

  await prisma.gymSetting.upsert({
    where: { id: 'default' },
    update: {},
    create: {
      id: 'default',
      gymName: 'WORKOUT Gym',
      gymAddress: 'C-Scheme, Jaipur, Rajasthan',
      gymContactNumber: '+91 98290 00000',
      ownerWhatsAppNumber: '+91 98290 00000',
      ownerEmail: process.env.ADMIN_SEED_EMAIL || 'owner@workoutgym.in',
    },
  });

  const adminEmail = process.env.ADMIN_SEED_EMAIL || 'owner@workoutgym.in';
  const adminPassword = process.env.ADMIN_SEED_PASSWORD;
  if (!adminPassword) {
    console.log('Set ADMIN_SEED_PASSWORD to create the initial owner account.');
    return;
  }

  const passwordHash = await bcrypt.hash(adminPassword, 12);
  await prisma.admin.upsert({
    where: { email: adminEmail },
    update: {},
    create: {
      name: 'Gym Owner',
      email: adminEmail,
      passwordHash,
      role: 'OWNER',
    },
  });

  console.log('Seed completed successfully.');
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
