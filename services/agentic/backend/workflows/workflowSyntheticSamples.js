const { createHash } = require('node:crypto');

const givenNames = ['Avery', 'Maya', 'Noah', 'Priya', 'Owen', 'Leila', 'Sam', 'Nina'];
const familyNames = ['Brooks', 'Stone', 'Chen', 'Shah', 'Rivera', 'Martin', 'Taylor', 'Patel'];
const departmentNames = ['Customer Operations', 'Business Systems', 'Product Support', 'Service Delivery', 'Finance Operations'];
const projectNames = ['Harbor Ridge', 'Cedar Point', 'Westbridge', 'Maple Grove', 'Northstar', 'Silver Creek'];

const words = value => String(value || '').replace(/([a-z\d])([A-Z])/g, '$1 $2').replace(/[_.-]+/g, ' ').toLowerCase();
const isoDate = value => /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value))
  && new Date(value).toISOString().slice(0, 10) === value;
const personName = /^[\p{L}\p{M}][\p{L}\p{M}'’-]*(?:[ -][\p{L}\p{M}][\p{L}\p{M}'’-]*)*$/u;
const contactEmail = /^[a-z0-9._%+-]+@example\.(?:test|com|org)$/i;
const examplePhone = /^\+?1?[ .-]*\(?[2-9]\d{2}\)?[ .-]*555[ .-]*01\d{2}$/;
const profilePatterns = [
  ['email', /\b(?:e ?mail(?: ?address)?|mailbox)\b/],
  ['telephone', /\b(?:phone|mobile|telephone)(?: ?number)?\b/],
  ['username', /\b(?:username|user name|handle)\b/],
  ['given_name', /\b(?:first|given) ?name\b/],
  ['family_name', /\b(?:last|family|sur) ?name\b/],
  ['postal_code', /\b(?:postal(?: ?code)?|zip(?: ?code)?)\b/],
  ['money', /\b(?:amount|(?:unit ?)?price|balance|total|budget|salary)\b/],
  ['integer', /\b(?:quantity|count|units|headcount)\b/],
  ['date', /\b(?:(?:start|end|due|birth|appointment|target|expiry|expiration) ?)?date\b/],
  ['street_address', /\b(?:address|street)\b/],
  ['department', /\bdepartment\b/],
  ['project', /\b(?:project|workspace) ?(?:name|title|label)\b/],
  ['role_name', /\brole ?(?:name|title|label)\b/],
  ['slug', /\bslug\b/],
  ['description', /\b(?:description|note|remarks)\b/],
  ['full_name', /\b(?:full|display|customer|employee|contact|person) ?name\b/],
];

function sampleProfile(reference, title) {
  const field = words(reference.slice(2));
  const profile = profilePatterns.find(([, pattern]) => pattern.test(field))?.[0];
  if (profile) return profile;
  if (field === 'name' && /\bproject\b/i.test(title)) return 'project';
  if (field === 'name' && /\brole\b/i.test(title)) return 'role_name';
  if (field === 'name' && /\b(?:employee|customer|user|contact|registrant)\b/i.test(title)) return 'full_name';
  return 'text';
}

const personProfiles = new Set(['email', 'telephone', 'username', 'given_name', 'family_name', 'full_name']);
const identityGroup = (reference, profile) => {
  if (!personProfiles.has(profile)) return '';
  const pattern = profilePatterns.find(([kind]) => kind === profile)?.[1];
  const field = words(reference.slice(2));
  return field.replace(profile === 'full_name' ? /(?:(?:full|display) ?)?name$/ : pattern, '').trim();
};

function valueShape(value) {
  if (value === '') return 'intentional blank';
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) return 'email format';
  if (isoDate(value)) return 'YYYY-MM-DD';
  if (/^\d+\.\d{2}$/.test(value)) return 'decimal with two places';
  if (/^\d+$/.test(value)) return 'whole number';
  if (/^\+\d[\d .()\-]{8,}$/.test(value)) return 'international phone format';
  if (personName.test(value)) return value.includes(' ') ? 'words separated by spaces' : 'single word';
  return 'text';
}

function sampleDataContext({ reference, profile, supplied, prepared }) {
  return JSON.stringify({
    input_to_fill: reference,
    input_type: profile,
    ...(personProfiles.has(profile) ? { fictional_identity_group: identityGroup(reference, profile) || 'case contact' } : {}),
    supplied_case_inputs: supplied.slice(0, 8).map(([parameter, value]) => ({ parameter, format: valueShape(value) })),
    earlier_fictional_values: prepared.slice(-5).map(([parameter, value]) => ({ parameter, value })),
    preserve_supplied_inputs: true,
    use_fictional_data_compatible_with_the_authored_case: true
  });
}

function validContextSample(value, profile, safeSample) {
  if (typeof value !== 'string' || !value) return false;
  // The shared arbitrary-text check treats digit groups as possible telephone
  // numbers. A valid, exact calendar date is safe for an authored date field.
  if (profile === 'date') return isoDate(value);
  if (!safeSample(value)) return false;
  if (profile === 'email') return contactEmail.test(value);
  if (profile === 'telephone') return examplePhone.test(value);
  if (profile === 'username') return /^[a-z][a-z0-9._-]{2,39}$/i.test(value);
  if (profile === 'given_name' || profile === 'family_name') return !value.includes(' ') && personName.test(value);
  if (profile === 'full_name') return value.includes(' ') && personName.test(value);
  if (profile === 'postal_code') return /^[a-z0-9][a-z0-9 -]{2,9}$/i.test(value) && /\d/.test(value);
  if (profile === 'money') return /^\d{1,7}\.\d{2}$/.test(value);
  if (profile === 'integer') return /^\d{1,6}$/.test(value);
  if (profile === 'slug') return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value);
  return true;
}

function contextualSample({ run, draft, reference, profile, prepared }) {
  const group = identityGroup(reference, profile);
  const seed = createHash('sha256').update(JSON.stringify([run.id || run.project_id, draft.client_id || draft.title, group])).digest();
  const fieldSeed = createHash('sha256').update(reference).digest()[0];
  const matchingName = type => Object.entries(prepared).find(([parameter, value]) =>
    sampleProfile(parameter, draft.title) === type && identityGroup(parameter, type) === group && personName.test(value))?.[1];
  const [fullGivenName, fullFamilyName] = (matchingName('full_name') || '').split(' ');
  const given = matchingName('given_name') || fullGivenName || givenNames[seed[0] % givenNames.length];
  const family = matchingName('family_name') || fullFamilyName || familyNames[seed[1] % familyNames.length];
  const suffix = String(seed.readUInt16BE(2) % 9900 + 100);
  const username = `${given}.${family}.${suffix}`.normalize('NFKD').replace(/[^a-zA-Z0-9._-]/g, '').toLowerCase();
  switch (profile) {
    case 'email': return `${username}@example.test`;
    case 'username': return username;
    case 'given_name': return given;
    case 'family_name': return family;
    case 'full_name': return `${given} ${family}`;
    case 'telephone': return `+1-202-555-01${String(seed[4] % 100).padStart(2, '0')}`;
    case 'postal_code': return '97035';
    case 'street_address': return `${120 + seed[4] % 80} Cedar Lantern Way`;
    case 'money': return (17.95 + fieldSeed % 60).toFixed(2);
    case 'integer': return String(2 + fieldSeed % 8);
    case 'date': return new Date(Date.UTC(new Date().getUTCFullYear(), 0, 10 + seed[4] % 120)).toISOString().slice(0, 10);
    case 'department': return departmentNames[(seed[4] + fieldSeed) % departmentNames.length];
    case 'project': return `${projectNames[seed[4] % projectNames.length]} QA ${suffix}`;
    case 'role_name': return `QA Access Reviewer ${suffix}`;
    case 'slug': return `qa-workspace-${suffix}`;
    case 'description': return 'Track the rollout, document test results, and review open follow-up items.';
    default: return undefined;
  }
}

module.exports = { sampleProfile, sampleDataContext, validContextSample, contextualSample };
