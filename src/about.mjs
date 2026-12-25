// The line under a restaurant's name, which says what it is and where: "Italian · Greenwich Village". A restaurant keeps
// it in about, an optional field. The catalog's are in src/catalog.json; a restaurant added from a link gets its own from
// the labels in its platform's answer.
export const ABOUT_MAX = 60;

// Two parts this long, with the dot between them, stay within ABOUT_MAX.
const PART_MAX = 28;

// A platform's label as one of the two parts, or null when it cannot be one. It is another company's text, so nothing
// about it is assumed: a control character, which the rules refuse, counts as whitespace, and a number means a distance or
// a delivery time, not a cuisine or a neighborhood.
function part(label) {
  if (typeof label !== 'string') return null;
  const text = label.replace(/[\s\p{Cc}]+/gu, ' ').trim();
  return text.length <= PART_MAX && /\p{L}/u.test(text) && !/\p{N}/u.test(text) ? text : null;
}

// The line for a cuisine and an area as a platform gave them: the parts that can be used, or null with none.
export const aboutText = (cuisine, area) => [part(cuisine), part(area)].filter(Boolean).join(' · ') || null;
