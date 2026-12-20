const FILES_API_URL = Deno.env.get('FILES_API_URL');

async function call(path: string, body: unknown) {
  const res = await fetch(`${FILES_API_URL}/${path}`, { method: 'POST', body: JSON.stringify(body) });
  return res.json();
}

export const files = {
  analyse: (fileId: string) => call('files-analyse', { fileId, language: 'en' }),
};
