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

module.exports = { normalizeSimcardPhone, setDeviceSimcardPhone };
