import { PrismaClient } from '@prisma/client';

export const prisma = new PrismaClient({
  log: process.env.NODE_ENV === 'development' ? ['warn', 'error'] : ['error'],
});

export async function generateMemberCode() {
  const year = new Date().getFullYear();
  const count = await prisma.member.count();
  const seq = String(count + 1).padStart(4, '0');
  return `WKT-${year}-${seq}`;
}

export function generateReceiptNo() {
  const ts = Date.now().toString(36).toUpperCase();
  const rand = Math.floor(100 + Math.random() * 900);
  return `RCPT-${ts}-${rand}`;
}

export function addMonths(date, months) {
  const d = new Date(date);
  d.setMonth(d.getMonth() + Number(months));
  return d;
}
