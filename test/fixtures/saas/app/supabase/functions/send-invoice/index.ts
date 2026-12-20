import { createClient } from 'npm:@supabase/supabase-js@2';
import { files } from '../_shared/files.ts';

Deno.serve(async (req) => {
  const { invoiceId, to } = await req.json().catch(() => ({}));
  const supabase = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
  await supabase.from('invoices').update({ status: 'sent', sent_to: to }).eq('id', invoiceId);
  await files.analyse(invoiceId);
  return new Response('ok');
});
