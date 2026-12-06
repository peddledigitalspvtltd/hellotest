const { createHash } = require('node:crypto');

const givenNames = ['Avery', 'Maya', 'Noah', 'Priya', 'Owen', 'Leila', 'Sam', 'Nina'];
const familyNames = ['Brooks', 'Stone', 'Chen', 'Shah', 'Rivera', 'Martin', 'Taylor', 'Patel'];
const departmentNames = ['Customer Operations', 'Business Systems', 'Product Support', 'Service Delivery', 'Finance Operations'];
const projectNames = ['Harbor Ridge', 'Cedar Point', 'Westbridge', 'Maple Grove', 'Northstar', 'Silver Creek'];
// Real places and organisation-style names, so a form that validates a city or country accepts them and a reviewer
// reads them as plausible. None identifies a customer or a live record.
const cityPlaces = [['Portland', 'Oregon', 'United States'], ['Austin', 'Texas', 'United States'], ['Denver', 'Colorado', 'United States'],
  ['Toronto', 'Ontario', 'Canada'], ['Manchester', 'England', 'United Kingdom'], ['Leeds', 'England', 'United Kingdom'], ['Sydney', 'New South Wales', 'Australia'],
  ['Hamburg', 'Hamburg', 'Germany']];
const companyNames = ['Northwind Logistics', 'Bluebird Analytics', 'Summit Ridge Partners', 'Lakeside Health Group', 'Evergreen Systems', 'Pioneer Retail Co'];
const jobTitles = ['QA Engineer', 'Product Manager', 'Operations Analyst', 'Support Lead', 'Finance Associate', 'Delivery Manager'];
const productNames = ['Trail Backpack 30L', 'Insulated Water Bottle', 'Wireless Desk Lamp', 'Ergonomic Keyboard', 'Canvas Tote Bag'];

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
  ['city', /\b(?:city|town)\b/],
  ['state', /\b(?:state|province|region)\b/],
  ['country', /\bcountry\b/],
  ['company', /\b(?:company|organi[sz]ation|employer|vendor|supplier)(?: ?name)?\b/],
  ['job_title', /\b(?:job ?title|position|designation)\b/],
  ['product', /\b(?:product|item|sku) ?name\b/],
  ['url', /\b(?:url|website|link)\b/],
  ['time', /\btime\b/],
  ['department', /\bdepartment\b/],
  ['project', /\b(?:project|workspace) ?(?:name|title|label)\b/],
  ['role_name', /\brole ?(?:name|title|label)\b/],
  ['slug', /\bslug\b/],
  ['description', /\b(?:description|note|remarks)\b/],
  ['full_name', /\b(?:full|display|customer|employee|contact|person) ?name\b/],
];

const DAY = 86_400_000;
const utcDay = now => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
const addDays = (date, days) => new Date(date.getTime() + days * DAY).toISOString().slice(0, 10);
const dateRole = field => /\b(?:birth|dob)\b/.test(field) ? 'birth'
  : /\b(?:end|finish|until|expiry|expiration|due|target|completion|close|closing)\b/.test(field) ? 'end'
    : /\b(?:start|begin|from|since|effective|appointment|opening)\b/.test(field) ? 'start' : 'point';
const dateGroup = field => field.replace(/\b(?:birth|dob|end|finish|until|expiry|expiration|due|target|completion|close|closing|start|begin|from|since|effective|appointment|opening|date)\b/g, ' ').replace(/\s+/g, ' ').trim();
/** The prepared date of the same group that this one must precede or follow, if any. */
function counterpartDate(reference, prepared) {
  const field = words(reference.slice(2)), role = dateRole(field), group = dateGroup(field);
  if (role !== 'start' && role !== 'end') return null;
  const wanted = role === 'start' ? 'end' : 'start';
  const entry = Object.entries(prepared || {}).find(([name, value]) => name !== reference && isoDate(String(value))
    && dateRole(words(name.slice(2))) === wanted && dateGroup(words(name.slice(2))) === group);
  return entry ? { role: wanted, value: entry[1] } : null;
}
/** Start-like dates are prepared before end-like dates so an end can be derived from its start. */
const preparationRank = reference => ({ start: 0, end: 2 }[dateRole(words(reference.slice(2)))] ?? 1);

function dateSample({ reference, prepared, seed, now }) {
  const role = dateRole(words(reference.slice(2))), today = utcDay(now), jitter = seed[4] % 14, counterpart = counterpartDate(reference, prepared);
  if (role === 'birth') return addDays(today, -(365 * (28 + seed[4] % 20) + 30));
  if (role === 'start') return counterpart ? addDays(new Date(counterpart.value), -14) > addDays(today, 0) ? addDays(new Date(counterpart.value), -14) : addDays(today, 1) : addDays(today, 7 + jitter);
  if (role === 'end') return counterpart ? addDays(new Date(counterpart.value), 14) : addDays(today, 21 + jitter);
  return addDays(today, 14 + jitter);
}

/** Cross-field rules a single field cannot express: an end follows its start, a schedule is not in the past, a birth date is an adult's. */
function validDate(value, { reference, prepared, now = new Date() } = {}) {
  if (!isoDate(value)) return false;
  if (!reference) return true;
  const role = dateRole(words(reference.slice(2))), today = utcDay(now), at = new Date(value);
  if (role === 'birth') { const age = (today - at) / (365.25 * DAY); return age >= 18 && age <= 90; }
  if (at < today) return false;
  const counterpart = counterpartDate(reference, prepared);
  if (!counterpart) return true;
  const other = new Date(counterpart.value);
  return role === 'end' ? at > other : at < other;
}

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

function sampleDataContext({ reference, profile, supplied, prepared, now = new Date() }) {
  const counterpart = profile === 'date' ? counterpartDate(reference, Object.fromEntries(prepared)) : null;
  return JSON.stringify({
    ...(profile === 'date' ? { today: utcDay(now).toISOString().slice(0, 10),
      date_rules: [`Use a real calendar date in YYYY-MM-DD, on or after today unless the field is a birth date.`,
        ...(counterpart ? [counterpart.role === 'start' ? `It must be after the start date ${counterpart.value}; a two-week span reads naturally.` : `It must be before the end date ${counterpart.value}.`] : [])] } : {}),
    ...(['city', 'state', 'country', 'company', 'job_title', 'product', 'url'].includes(profile) ? { realism: `Use a real, plausible ${profile.replace('_', ' ')} that suits the test case, not a placeholder like "Test ${profile}".` } : {}),
    input_to_fill: reference,
    input_type: profile,
    ...(personProfiles.has(profile) ? { fictional_identity_group: identityGroup(reference, profile) || 'case contact' } : {}),
    supplied_case_inputs: supplied.slice(0, 8).map(([parameter, value]) => ({ parameter, format: valueShape(value) })),
    earlier_fictional_values: prepared.slice(-5).map(([parameter, value]) => ({ parameter, value })),
    preserve_supplied_inputs: true,
    use_fictional_data_compatible_with_the_authored_case: true
  });
}

function validContextSample(value, profile, safeSample, context) {
  if (typeof value !== 'string' || !value) return false;
  // The shared arbitrary-text check treats digit groups as possible telephone
  // numbers. A valid, exact calendar date is safe for an authored date field.
  if (profile === 'date') return validDate(value, context);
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
  if (profile === 'city' || profile === 'state' || profile === 'country') return personName.test(value) && value.length <= 60;
  if (profile === 'company' || profile === 'job_title' || profile === 'product') return /^[\p{L}\p{N}][\p{L}\p{N} &'’.,-]{1,79}$/u.test(value);
  if (profile === 'url') return /^https:\/\/(?:[a-z0-9-]+\.)*example\.(?:test|com|org)(?:\/[\w./%-]*)?$/i.test(value);
  if (profile === 'time') return /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
  return true;
}

function contextualSample({ run, draft, reference, profile, prepared, now = new Date() }) {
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
    case 'date': return dateSample({ reference, prepared, seed, now });
    case 'city': return cityPlaces[seed[5] % cityPlaces.length][0];
    case 'state': return cityPlaces[seed[5] % cityPlaces.length][1];
    case 'country': return cityPlaces[seed[5] % cityPlaces.length][2];
    case 'company': return companyNames[(seed[5] + fieldSeed) % companyNames.length];
    case 'job_title': return jobTitles[(seed[5] + fieldSeed) % jobTitles.length];
    case 'product': return productNames[(seed[5] + fieldSeed) % productNames.length];
    case 'url': return 'https://www.example.com/products';
    case 'time': return `${String(9 + seed[4] % 8).padStart(2, '0')}:${['00', '15', '30', '45'][seed[5] % 4]}`;
    case 'department': return departmentNames[(seed[4] + fieldSeed) % departmentNames.length];
    case 'project': return `${projectNames[seed[4] % projectNames.length]} QA ${suffix}`;
    case 'role_name': return `QA Access Reviewer ${suffix}`;
    case 'slug': return `qa-workspace-${suffix}`;
    case 'description': return 'Track the rollout, document test results, and review open follow-up items.';
    default: return undefined;
  }
}

module.exports = { sampleProfile, sampleDataContext, validContextSample, contextualSample, preparationRank, counterpartDate };
