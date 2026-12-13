// Turn whatever people type in Excel into WhatsApp-ready digits (country code + number).
// Returns null when the value can't be a phone number.
function normalizePhone(raw, countryCode = '91') {
  if (raw === null || raw === undefined) return null;
  let s = String(raw).trim();
  if (!s) return null;
  // Excel sometimes stores numbers as 9.19876543210E+11
  if (/^\d+(\.\d+)?e\+\d+$/i.test(s)) s = Number(s).toFixed(0);
  const hasPlus = s.startsWith('+');
  let d = s.replace(/\D/g, '');
  if (!d) return null;
  if (hasPlus) return valid(d);
  if (d.startsWith('00')) return valid(d.slice(2));
  d = d.replace(/^0+/, '');               // 09876543210 → 9876543210
  const cc = String(countryCode || '').replace(/\D/g, '');
  if (cc === '91' && d.length === 10) return valid(cc + d);
  if (cc && d.startsWith(cc) && d.length > cc.length + 6) return valid(d);
  if (cc && d.length >= 6 && d.length <= 10) return valid(cc + d);
  return valid(d);
}

function valid(d) { return d.length >= 8 && d.length <= 15 ? d : null; }

module.exports = { normalizePhone };
