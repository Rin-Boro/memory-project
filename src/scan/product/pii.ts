// Names, not values: we never read the data, only the schema. A name is a hint a person checks,
// so the map says "looks like personal data", and the rules lean towards false alarms over misses.

const SECRET =
  /^(password|passwd|pass_?hash|password_?hash|hashed_?password|secret|api_?key|.*_?token|token|otp|pin_?code|private_?key|client_?secret|totp_?secret)$/i;

const PII: RegExp[] = [
  /^e_?mail$|e_?mail_?(address)?$|^contact_?e_?mail/i,
  /phone|mobile|^tel$|telephone|whats_?app|telegram/i,
  /address|street|city|zip|postal|post_?code|country/i,
  /^(first|last|middle|full|given|family|sur)_?name$|^surname$|^patronymic$/i,
  /birth|^dob$|^age$/i,
  /passport|ssn|^inn$|snils|national_?id|tax_?id|driver_?licen/i,
  /^ip$|ip_?address|user_?agent|^location$|^lat(itude)?$|^lng$|^lon(gitude)?$|geo/i,
  /gender|^sex$/i,
  /card_?number|^iban$|account_?number|^cvv$/i,
];

// "name" alone is personal on a User or a Customer, and just a label on a Product
const PERSON_MODELS = /user|customer|client|member|profile|account|person|employee|contact|lead|patient|student|author/i;

export function sensitivity(column: string, model = ''): 'pii' | 'secret' | undefined {
  if (SECRET.test(column)) return 'secret';
  if (PII.some((r) => r.test(column))) return 'pii';
  if (/^(name|username|nickname|display_?name|avatar|image|photo)$/i.test(column) && PERSON_MODELS.test(model)) return 'pii';
  return undefined;
}
