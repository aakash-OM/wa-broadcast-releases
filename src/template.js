// Message templates: {name}, {company}, {phone} variables and {Hi|Hello|Namaste} spin text.
const VARS = ['name', 'company', 'phone'];

function firstName(n) { return String(n || '').trim().split(/\s+/)[0] || ''; }

function render(body, contact = {}, rand = Math.random) {
  let out = String(body || '');
  // Variables first so "{name}" is never treated as a one-option spin.
  out = out.replace(/\{\s*(name|fullname|company|phone)\s*\}/gi, (_, v) => {
    v = v.toLowerCase();
    if (v === 'name') return firstName(contact.name) || '';
    if (v === 'fullname') return contact.name || '';
    return contact[v] || '';
  });
  out = out.replace(/\{([^{}]*\|[^{}]*)\}/g, (_, opts) => {
    const parts = opts.split('|');
    return parts[Math.floor(rand() * parts.length)].trim();
  });
  // Tidy stray spaces, but never inside a ``` block: that is where pasted tables keep their columns.
  return out.split(/(```[\s\S]*?```)/).map((p, i) => (i % 2 ? p : p.replace(/[ \t]{2,}/g, ' ').replace(/ +([,.!?])/g, '$1'))).join('').trim();
}

module.exports = { render, VARS };
