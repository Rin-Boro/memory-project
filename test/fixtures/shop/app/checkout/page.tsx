'use client';
import Link from 'next/link';
import { useState } from 'react';

// WHY: guests can order without an account, sign-up after payment converts better #checkout
export default function Checkout() {
  const [name, setName] = useState('');
  const submit = async () => {
    const order = { name, phone: '', address: '' };
    // TODO(until 2020-01-01): drop the old address format
    await fetch('/api/orders', { method: 'POST', body: JSON.stringify(order) });
  };
  const lesson = `
// TODO: this one is inside a string and must not be found
`;
  return (
    <form onSubmit={submit}>
      <input name="name" />
      <input name="phone" type="tel" />
      <textarea name="address" />
      <Link href="/orders">My orders</Link>
      {lesson}
    </form>
  );
}
