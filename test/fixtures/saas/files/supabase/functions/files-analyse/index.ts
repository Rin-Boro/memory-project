Deno.serve(async (req) => {
  const body = await req.json();
  const id = body.fileId;
  const lang = body.lang;
  return Response.json({ id, lang });
});
