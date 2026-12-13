// Excel/CSV in and out.
const ExcelJS = require('exceljs');
const { Readable } = require('stream');
const { normalizePhone } = require('./phone');

// Header words we recognise (English, Hindi, Gujarati, Marathi and common variants)
const HEADERS = {
  name: ['name', 'full name', 'customer', 'customer name', 'client', 'नाम', 'નામ', 'नाव'],
  phone: ['phone', 'phone number', 'mobile', 'mobile number', 'mobile no', 'whatsapp', 'whatsapp number', 'number', 'contact', 'contact number', 'फ़ोन', 'फोन', 'मोबाइल', 'ફોન', 'મોબાઇલ', 'मोबाईल'],
  company: ['company', 'business', 'shop', 'firm', 'organisation', 'organization', 'कंपनी', 'दुकान', 'કંપની', 'દુકાન', 'कंपनी'],
};

async function sampleWorkbook() {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Contacts');
  ws.columns = [
    { header: 'Name', key: 'name', width: 24 },
    { header: 'Phone', key: 'phone', width: 18 },
    { header: 'Company', key: 'company', width: 24 },
  ];
  ws.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1FB862' } };
  [
    ['Rahul Sharma', '9876543210', 'Sharma Traders'],
    ['Priya Patel', '+91 98765 43211', 'Patel Sarees'],
    ['Amit Verma', '09876543212', 'Verma Motors'],
  ].forEach((r) => ws.addRow(r));
  ws.getColumn('phone').numFmt = '@';
  return wb.xlsx.writeBuffer();
}

function cellText(v) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'object') {
    if (v.text) return String(v.text);
    if (v.result !== undefined) return String(v.result);
    if (v.richText) return v.richText.map((r) => r.text).join('');
    if (v instanceof Date) return v.toISOString();
  }
  return String(v);
}

async function readRows(buffer, filename) {
  const wb = new ExcelJS.Workbook();
  if (/\.csv$/i.test(filename || '')) {
    let text = buffer.toString('utf8').replace(/^﻿/, '');
    await wb.csv.read(Readable.from([text]));
  } else {
    await wb.xlsx.load(buffer);
  }
  const ws = wb.worksheets[0];
  if (!ws) return [];
  const rows = [];
  ws.eachRow({ includeEmpty: false }, (row) => {
    const vals = [];
    row.eachCell({ includeEmpty: true }, (cell, col) => { vals[col - 1] = cellText(cell.value).trim(); });
    rows.push(vals);
  });
  return rows;
}

function detectColumns(rows) {
  const norm = (s) => String(s || '').toLowerCase().replace(/[_.:#-]/g, ' ').replace(/\s+/g, ' ').trim();
  for (let r = 0; r < Math.min(rows.length, 5); r++) {
    const map = {};
    (rows[r] || []).forEach((h, i) => {
      const n = norm(h);
      for (const [key, words] of Object.entries(HEADERS)) if (map[key] === undefined && words.includes(n)) map[key] = i;
    });
    if (map.phone !== undefined) return { headerRow: r, map };
  }
  // No header: guess the column that looks most like phone numbers; name = first text column
  const sample = rows.slice(0, 20);
  const width = Math.max(0, ...sample.map((r) => r.length));
  let phoneCol = -1, best = 0;
  for (let i = 0; i < width; i++) {
    const hits = sample.filter((r) => normalizePhone(r[i])).length;
    if (hits > best) { best = hits; phoneCol = i; }
  }
  if (phoneCol < 0) return null;
  const others = [...Array(width).keys()].filter((i) => i !== phoneCol);
  return { headerRow: -1, map: { phone: phoneCol, name: others[0], company: others[1] } };
}

// → { contacts:[{name, phone, company}], invalid:[{row, value}] }
async function parseContacts(buffer, filename, countryCode) {
  const rows = await readRows(buffer, filename);
  const det = detectColumns(rows);
  if (!det) return { contacts: [], invalid: [], error: 'NO_PHONE_COLUMN' };
  const { headerRow, map } = det;
  const contacts = [], invalid = [];
  rows.forEach((r, idx) => {
    if (idx <= headerRow) return;
    const rawPhone = r[map.phone];
    const name = map.name !== undefined ? (r[map.name] || '') : '';
    const company = map.company !== undefined ? (r[map.company] || '') : '';
    if (!rawPhone && !name) return; // blank row
    const phone = normalizePhone(rawPhone, countryCode);
    if (!phone) invalid.push({ row: idx + 1, value: rawPhone || '' });
    else contacts.push({ name: name.slice(0, 80), phone, company: company.slice(0, 80) });
  });
  return { contacts, invalid };
}

const STATUS_LABEL = { sent: 'Sent', skipped: 'Skipped', failed: 'Failed', pending: 'Pending' };

async function reportWorkbook(c) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Report');
  ws.columns = [
    { header: 'Name', key: 'name', width: 24 },
    { header: 'Phone', key: 'phone', width: 18 },
    { header: 'Company', key: 'company', width: 22 },
    { header: 'Status', key: 'status', width: 12 },
    { header: 'Reason', key: 'error', width: 30 },
    { header: 'Time', key: 'at', width: 22 },
  ];
  ws.getRow(1).font = { bold: true };
  for (const it of c.items) {
    ws.addRow({ ...it, status: STATUS_LABEL[it.status] || it.status, error: it.error || '', at: it.at ? new Date(it.at).toLocaleString('en-IN') : '' });
  }
  return wb.xlsx.writeBuffer();
}

module.exports = { sampleWorkbook, parseContacts, reportWorkbook, detectColumns, readRows };
