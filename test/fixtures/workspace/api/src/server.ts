import express from 'express';

const app = express();

app.post('/api/orders', (req, res) => {
  res.json({ ok: true, email: req.body.email });
});

app.get('/api/orders/:id', (req, res) => {
  res.json({ id: req.params.id });
});

app.listen(3000);
