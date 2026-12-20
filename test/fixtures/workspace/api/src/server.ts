import express from 'express';
import { z } from 'zod';

const app = express();

const Signup = z.object({ email: z.string(), plan: z.string() }).strict();

app.post('/api/orders', (req, res) => {
  res.json({ ok: true, email: req.body.email });
});

app.post('/api/signup', (req, res) => {
  const data = Signup.parse(req.body);
  res.json(data);
});

app.get('/api/orders/:id', (req, res) => {
  res.json({ id: req.params.id });
});

app.listen(3000);
