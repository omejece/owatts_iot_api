/*
 * SIM card phone numbers of devices.
 *
 * The number is entered on the device list (devicelists.simcard_phone) and kept in the
 * device's data JSON as data.simcard_phone, which is what the device detail returns.
 */

// "+234 803 123 4567", "0803-123-4567" -> "+2348031234567", "08031234567".
// Returns { phone } (null when empty, to clear it) or { error }.
function normalizeSimcardPhone(input) {
  if (input === undefined) return { phone: undefined }; // not sent: leave it as it is
  if (input === null) return { phone: null };
  const raw = String(input).trim();
  if (raw === '') return { phone: null };
  const phone = raw.replace(/[\s\-().]/g, '');
  if (!/^\+?\d{7,15}$/.test(phone)) {
    return { error: 'simcard_phone must be a phone number of 7 to 15 digits, optionally starting with +' };
  }
  return { phone };
}

// Set (or clear) data.simcard_phone on the device with this IMEI, if there is one.
// One JSON_SET in SQL, so a meter reading saved at the same moment is not overwritten.
async function setDeviceSimcardPhone(sequelize, imei, phone, transaction) {
  const [, meta] = await sequelize.query(
    "UPDATE `devices` SET `data` = JSON_SET(COALESCE(NULLIF(`data`, ''), '{}'), '$.simcard_phone', ?), `updatedAt` = NOW() WHERE `imei` = ?",
    { replacements: [phone, imei], transaction }
  );
  return meta && meta.affectedRows !== undefined ? meta.affectedRows : meta;
}

// The ICCID a device reported, from data.simcard_iccd. Meters send it with stray bytes
// around it (e.g. "89234010004813456273\u0016"), so take the 89... digit run.
function deviceIccid(data) {
  if (!data) return null;
  const d = typeof data === 'string' ? (() => { try { return JSON.parse(data); } catch (e) { return {}; } })() : data;
  const digits = String(d.simcard_iccd == null ? '' : d.simcard_iccd).replace(/\D/g, '');
  const m = digits.match(/89\d{17,18}/);
  return m ? m[0] : (digits.length >= 18 ? digits : null);
}

// Same SIM? Some meters report the ICCID without its last (check) digit.
function sameIccid(a, b) {
  if (!a || !b) return false;
  if (a === b) return true;
  const [s, l] = a.length < b.length ? [a, b] : [b, a];
  return s.length >= 19 && l.length === s.length + 1 && l.startsWith(s);
}

/*
 * Copy phone numbers from the simcards table into devices.data.simcard_phone, for every
 * device whose reported ICCID is one of those SIM cards. Only devices whose number
 * differs are written. simcards: [{ iccid, phone }] (all of them, or just the uploaded ones).
 * Returns { matched, updated: [{ imei, iccid, phone }] }.
 */
async function syncDevicePhones(sequelize, simcards) {
  const byIccid = new Map(simcards.map((s) => [s.iccid, s.phone]));
  const by19 = new Map(simcards.map((s) => [s.iccid.slice(0, 19), s.phone]));
  const devices = await sequelize.query('SELECT imei, data FROM devices', { type: sequelize.QueryTypes.SELECT });
  let matched = 0; const updated = [];
  for (const dev of devices) {
    const iccid = deviceIccid(dev.data);
    if (!iccid) continue;
    const phone = byIccid.get(iccid) || (iccid.length === 19 ? by19.get(iccid) : undefined);
    if (!phone) continue;
    matched++;
    let current; try { current = JSON.parse(dev.data || '{}').simcard_phone; } catch (e) { current = undefined; }
    if (current === phone) continue;
    await setDeviceSimcardPhone(sequelize, dev.imei, phone);
    updated.push({ imei: dev.imei, iccid, phone });
  }
  return { matched, updated };
}

module.exports = { normalizeSimcardPhone, setDeviceSimcardPhone, deviceIccid, sameIccid, syncDevicePhones };
