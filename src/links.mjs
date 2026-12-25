// Reading a link the user pastes: which platform's restaurant page it is, and which restaurant.
const SLUG = /^[a-z0-9-]+$/;
const LANGUAGE = /^[a-z]{2}(-[a-z]{2})?$/; // en, en-us, fr-ca

// The host and the parts of the path, in lower case, of what a person pasted; null for anything but a web address.
function addressIn(text) {
  if (typeof text !== 'string') return null;
  const raw = text.trim();
  if (!raw || raw.length > 500) return null;
  // No scheme gets https://; http:// reads like https://; any other scheme (javascript:, ftp://) is no link.
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : /^[a-z][a-z0-9+.-]*:/i.test(raw) ? null : `https://${raw}`;
  let url;
  try { url = new URL(withScheme); } catch { return null; }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  return { host: url.hostname.toLowerCase(), path: url.pathname.replace(/\/+$/, '').split('/').slice(1).map(p => p.toLowerCase()) };
}
const isResy = host => host === 'resy.com' || host === 'www.resy.com';

export function parseRestaurantLink(text) {
  const { host, path } = addressIn(text) ?? {};
  if (isResy(host)) {
    const [a, location, b, slug, ...rest] = path;
    if (a === 'cities' && b === 'venues' && !rest.length && SLUG.test(location ?? '') && SLUG.test(slug ?? '')) return { platform: 'resy', location, slug };
  } else if (host === 'doordash.com' || host === 'www.doordash.com') {
    const [a, b, slug, ...rest] = LANGUAGE.test(path[0]) ? path.slice(1) : path; // /en-US/reservations/r/<slug> is the same page
    if (a === 'reservations' && b === 'r' && !rest.length && SLUG.test(slug ?? '')) return { platform: 'doordash', slug };
  }
  return null;
}

// An older link to a restaurant on Resy, resy.com/cities/ny/<slug>. It does not say which restaurant: its short place code is
// not the one a lookup needs, and the bot does not guess that one. src/adding.mjs says where the person finds today's link.
export function isOlderResyLink(text) {
  const { host, path } = addressIn(text) ?? {};
  if (!isResy(host)) return false;
  const [a, place, slug, ...rest] = path;
  return a === 'cities' && /^[a-z]+$/.test(place ?? '') && SLUG.test(slug ?? '') && slug !== 'venues' && !rest.length;
}

export function matchesLink(restaurant, parsed) {
  if (!restaurant || !parsed || restaurant.platform !== parsed.platform) return false;
  if (parsed.platform === 'resy') return restaurant.resy?.slug === parsed.slug && restaurant.resy?.location === parsed.location;
  return restaurant.doordash?.slug === parsed.slug;
}

export function sameRestaurant(a, b) {
  if (!a || !b || a.platform !== b.platform) return false;
  if (a.platform === 'resy') return a.resy?.venueId != null && a.resy.venueId === b.resy?.venueId;
  return !!a.doordash?.storeId && a.doordash.storeId === b.doordash?.storeId;
}
