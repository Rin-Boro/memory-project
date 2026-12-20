export default function Cart() {
  const checkout = (email: string) => fetch('/api/orders', { method: 'POST', body: JSON.stringify({ email }) });
  const track = () => fetch('/api/track', { method: 'POST' });
  return <button onClick={() => (checkout('a@b.c'), track())}>Buy</button>;
}
