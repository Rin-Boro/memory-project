import { prisma } from '../../../lib/prisma';

// HACK: phone is stored as typed, normalisation is in [[0002]]
export async function POST(req: Request) {
  const { name, phone, address } = await req.json();
  // TODO(when next >= 14): move to a server action
  const order = await prisma.order.create({ data: { name, phone, address, status: 'pending' } });
  return Response.json(order);
}

export async function GET() {
  return Response.json(await prisma.order.findMany());
}
