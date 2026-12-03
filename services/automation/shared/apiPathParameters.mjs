/** Replace explicit path references before ordinary URL interpolation. The
 * reference can supply one encoded path segment and cannot change the origin. */
export function expandApiPathParameters(template, resolve) {
  if (!/\{@[tsr]\./i.test(template)) return template;
  const end = template.search(/[?#]/);
  const route = end < 0 ? template : template.slice(0, end);
  const suffix = end < 0 ? '' : template.slice(end);
  const start = /^(?:[A-Za-z][\w+.-]*:)?\/\/[^/]*/.exec(route)?.[0].length || 0;
  const slots = /\/\{(@[tsr]\.[a-z][\w-]*)\}(?=\/|$)/gi;
  const path = route.slice(start).replace(slots, (_slot, reference) => {
    const value = resolve(reference);
    if (typeof value !== 'string' || !value || value === reference || value === '.' || value === '..') {
      throw new Error(`API URL path requires a valid value for ${reference}.`);
    }
    return '/' + encodeURIComponent(value);
  });
  const expanded = route.slice(0, start) + path + suffix;
  if (/\{@[tsr]\./i.test(expanded)) throw new Error('An encoded API parameter must occupy one complete URL path segment.');
  return expanded;
}

// The standalone export has no application dependencies.
export const portableApiPathParameters = expandApiPathParameters.toString().replace('(template, resolve)', '(template: string, resolve: (reference: string) => string)');
