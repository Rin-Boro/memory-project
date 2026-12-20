import Stripe from 'stripe';
import { prisma } from '../../../../../lib/prisma';

const stripe = new Stripe('sk_test');

// ?: should a failed payment move the order to cancelled?
export async function POST(_req: Request, { params }: { params: { id: string } }) {
  await stripe.paymentIntents.create({ amount: 100, currency: 'usd' });
  // see [[9999]] for the retry policy
  await prisma.order.update({ where: { id: params.id, status: 'pending' }, data: { status: 'paid' } });
  return Response.json({ ok: true });
}
