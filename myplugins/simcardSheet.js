/*
 * Reading the network's SIM line list (Excel), as exported by the provider:
 *
 *   publicIdentifier | simNumber             | businessType | name              | billingAccount | status
 *   9033950217       | 89234010004813457438  | Postpaid     | ONEWATTSOLAR LINE | 3439595081     | active
 *
 * publicIdentifier is the phone number (Excel drops its leading 0), simNumber the ICCID.
 * The sheet is found by its headers, so extra sheets and extra columns are ignored.
 */
const ExcelJS = require('exceljs');

const HEADERS = {
  phone: ['publicidentifier', 'phonenumber', 'phone', 'msisdn', 'simcardphone'],
  iccid: ['simnumber', 'iccid', 'simcardiccd', 'simcardiccid'],
  business_type: ['businesstype'],
  name: ['name'],
  billing_account: ['billingaccount'],
  status: ['status'],
};
const key = (v) => String(v == null ? '' : v).toLowerCase().replace(/[^a-z]/g, '');

// An ExcelJS cell value as plain text (numbers, rich text, formulas, hyperlinks).
function cellText(v) {
  if (v == null) return '';
  if (typeof v === 'object') {
    if (v.richText) return v.richText.map((t) => t.text).join('');
    if (v.result !== undefined) return cellText(v.result);
    if (v.text !== undefined) return cellText(v.text);
    if (v instanceof Date) return v.toISOString();
  }
  return String(v);
}

// The ICCID as 19-20 digits, or null. A number cell longer than 15 digits has lost its
// last digits in Excel, so it is refused rather than saved wrong.
function cleanIccid(raw) {
  if (typeof raw === 'number') {
    return Number.isSafeInteger(raw) && String(raw).length >= 18 ? String(raw) : { error: 'ICCID is stored as a number in Excel and has lost digits; format the column as text' };
  }
  const d = cellText(raw).replace(/\D/g, '');
  if (!/^\d{18,22}$/.test(d)) return { error: 'ICCID must be 18 to 22 digits' };
  return d;
}

// Nigerian numbers in the local 11-digit form: 9031260158 -> 09031260158,
// 2349031260158 / +2349031260158 -> 09031260158. Other numbers: 7-15 digits as given.
function cleanPhone(raw) {
  let d = cellText(typeof raw === 'number' ? Math.round(raw) : raw).trim().replace(/[\s\-().]/g, '');
  const plus = d.startsWith('+');
  d = d.replace(/\D/g, '');
  if (/^[789]\d{9}$/.test(d)) return '0' + d;
  if (/^234[789]\d{9}$/.test(d)) return '0' + d.slice(3);
  if (/^0[789]\d{9}$/.test(d)) return d;
  if (/^\d{7,15}$/.test(d)) return (plus ? '+' : '') + d;
  return { error: 'phone number must be 7 to 15 digits' };
}

/*
 * buffer (an .xlsx file) -> { sheet, rows: [{ iccid, phone, business_type, name,
 * billing_account, status, row }], skipped: [{ row, reason }], duplicates }
 * Throws an Error with a user-facing message when no sheet has the needed headers.
 */
async function parseSimcardWorkbook(buffer) {
  const wb = new ExcelJS.Workbook();
  try { await wb.xlsx.load(buffer); }
  catch (e) { throw new Error('The file is not a readable .xlsx Excel file'); }

  for (const ws of wb.worksheets) {
    // the header row is one of the first 10 rows
    for (let h = 1; h <= Math.min(10, ws.rowCount); h++) {
      const cols = {};
      ws.getRow(h).eachCell((cell, col) => {
        const k = key(cellText(cell.value));
        for (const [field, names] of Object.entries(HEADERS)) {
          if (cols[field] === undefined && names.includes(k)) cols[field] = col;
        }
      });
      if (cols.phone === undefined || cols.iccid === undefined) continue;

      const byIccid = new Map(); const skipped = []; let duplicates = 0;
      for (let r = h + 1; r <= ws.rowCount; r++) {
        const row = ws.getRow(r);
        const get = (f) => (cols[f] === undefined ? '' : row.getCell(cols[f]).value);
        const rawPhone = get('phone'), rawIccid = get('iccid');
        if (cellText(rawPhone).trim() === '' && cellText(rawIccid).trim() === '') continue; // empty row
        const iccid = cleanIccid(rawIccid);
        if (typeof iccid !== 'string') { skipped.push({ row: r, reason: iccid.error }); continue; }
        const phone = cleanPhone(rawPhone);
        if (typeof phone !== 'string') { skipped.push({ row: r, reason: phone.error }); continue; }
        const text = (f, max) => { const t = cellText(get(f)).trim(); return t ? t.slice(0, max) : null; };
        if (byIccid.has(iccid)) duplicates++;
        byIccid.set(iccid, {           // a repeated ICCID: the last row wins
          iccid, phone, row: r,
          business_type: text('business_type', 50),
          name: text('name', 100),
          billing_account: text('billing_account', 50),
          status: text('status', 30),
        });
      }
      return { sheet: ws.name, rows: [...byIccid.values()], skipped, duplicates };
    }
  }
  throw new Error('No sheet has the columns publicIdentifier (phone number) and simNumber (ICCID)');
}

module.exports = { parseSimcardWorkbook, cleanIccid, cleanPhone };
