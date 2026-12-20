export default function Cart() {
  const checkout = (email: string) => fetch('/api/orders', { method: 'POST', body: JSON.stringify({ email }) });
  const track = () => fetch('/api/track', { method: 'POST' });
  // the API renamed plan → tier on its side once; this still sends the old shape
  const signup = (email: string, tier: string) => fetch('/api/signup', { method: 'POST', body: JSON.stringify({ email, tier }) });
  return <button onClick={() => (checkout('a@b.c'), track(), signup('a@b.c', 'pro'))}>Buy</button>;
}
