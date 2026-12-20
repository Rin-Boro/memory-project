import { supabase } from '../supabase';

export default function Invoices() {
  const send = (invoiceId: string, to: string) => supabase.functions.invoke('send-invoice', { body: { invoiceId, to, copy: true } });
  return <button onClick={() => send('1', 'a@b.c')}>Send</button>;
}
