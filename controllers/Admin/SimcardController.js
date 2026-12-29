/*
 * SIM card lines (simcards table): upload the network's line list (Excel), list, search,
 * delete. An upload also copies each phone number into data.simcard_phone of the devices
 * that reported that SIM's ICCID.
 */
const Sequelize = require('sequelize');
const multer = require('multer');
const models = require('../../models');
const { parseSimcardWorkbook } = require('../../myplugins/simcardSheet');
const { deviceIccid, sameIccid, syncDevicePhones } = require('../../myplugins/simcardPhone');

const Simcard = models.simcard;
const sequelize = models.sequelize;
const Op = Sequelize.Op;

const MAX_FILE_BYTES = 10 * 1024 * 1024;
const FIELDS = ['phone', 'business_type', 'name', 'billing_account', 'status'];

// multipart/form-data with the Excel file in the field "file"
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_FILE_BYTES, files: 1 } }).single('file');

const fail = (res, message, code = 400, data = {}) => res.status(code).json({ success: false, message, data });

// { imei, iccid } of every device that reported a SIM card
async function devicesWithIccid() {
  const rows = await sequelize.query('SELECT imei, data FROM devices', { type: Sequelize.QueryTypes.SELECT });
  return rows.map((r) => ({ imei: r.imei, iccid: deviceIccid(r.data) })).filter((r) => r.iccid);
}
const devicesFor = (iccid, devices) => devices.filter((d) => sameIccid(d.iccid, iccid)).map((d) => d.imei);

module.exports = {

  /*
   * POST /simcard/upload (multipart: file = .xlsx; optional apply_to_devices=false)
   * New ICCIDs are added, known ones updated. Nothing is deleted.
   */
  upload: (req, res) => {
    upload(req, res, async (err) => {
      if (err) {
        return fail(res, err.code === 'LIMIT_FILE_SIZE' ? `The file is larger than ${MAX_FILE_BYTES / 1024 / 1024} MB` : (err.message || 'Upload failed'));
      }
      if (!req.file) { return fail(res, 'Send the Excel file in the form field "file"'); }
      try {
        const sheet = await parseSimcardWorkbook(req.file.buffer);
        if (!sheet.rows.length) { return fail(res, 'No SIM card rows were found in the file', 400, { skipped: sheet.skipped.slice(0, 100) }); }

        // compare with what is stored, to report what changed
        const existing = new Map();
        for (let i = 0; i < sheet.rows.length; i += 1000) {
          const chunk = sheet.rows.slice(i, i + 1000).map((r) => r.iccid);
          (await Simcard.findAll({ where: { iccid: { [Op.in]: chunk } }, raw: true })).forEach((s) => existing.set(s.iccid, s));
        }
        let inserted = 0, updated = 0, unchanged = 0;
        const changed = [];
        for (const r of sheet.rows) {
          const old = existing.get(r.iccid);
          if (!old) { inserted++; changed.push(r); }
          else if (FIELDS.some((f) => (old[f] || null) !== (r[f] || null))) { updated++; changed.push(r); }
          else { unchanged++; }
        }

        await sequelize.transaction(async (t) => {
          for (let i = 0; i < changed.length; i += 500) {
            await Simcard.bulkCreate(
              changed.slice(i, i + 500).map(({ row, ...r }) => r),
              { updateOnDuplicate: [...FIELDS, 'updatedAt'], transaction: t }
            );
          }
        });

        const applyToDevices = String((req.body && req.body.apply_to_devices) ?? 'true') !== 'false';
        const devices = applyToDevices ? await syncDevicePhones(sequelize, sheet.rows) : null;

        res.status(200).json({
          success: true,
          message: `${inserted} added, ${updated} updated, ${unchanged} unchanged` +
            (sheet.skipped.length ? `, ${sheet.skipped.length} rows skipped` : '') +
            (devices ? `; ${devices.updated.length} device(s) got their SIM phone number` : ''),
          data: {
            sheet: sheet.sheet,
            rows: sheet.rows.length,
            inserted, updated, unchanged,
            duplicate_rows: sheet.duplicates,
            skipped: sheet.skipped.slice(0, 100),
            skipped_count: sheet.skipped.length,
            devices_matched: devices ? devices.matched : null,
            devices_updated: devices ? devices.updated : null,
          },
        });
      } catch (e) {
        console.log(e);
        fail(res, e.message || 'Could not read the file');
      }
    });
  },

  /*
   * GET /simcard/read?search=&status=&in_use=yes|no&page=1&limit=50
   * search matches part of the ICCID or phone number. Each row lists the devices
   * (IMEIs) that reported this SIM.
   */
  read: async (req, res) => {
    try {
      const q = req.query || {};
      const limit = Math.min(Math.max(parseInt(q.limit, 10) || 50, 1), 1000);
      const page = Math.max(parseInt(q.page, 10) || 1, 1);
      const where = {};
      if (q.search) {
        const s = String(q.search).replace(/[\s\-()+]/g, '');
        where[Op.or] = [{ iccid: { [Op.like]: `%${s}%` } }, { phone: { [Op.like]: `%${s}%` } }];
      }
      if (q.status) { where.status = q.status; }

      const devices = await devicesWithIccid();
      let rows = await Simcard.findAll({ where, order: [['phone', 'ASC']], raw: true });
      rows = rows.map((s) => ({ ...s, devices: devicesFor(s.iccid, devices) }));
      if (q.in_use === 'yes') rows = rows.filter((s) => s.devices.length);
      if (q.in_use === 'no') rows = rows.filter((s) => !s.devices.length);

      res.status(200).json({
        success: true,
        message: 'Successfull',
        data: rows.slice((page - 1) * limit, page * limit),
        meta: { total: rows.length, page, limit, pages: Math.ceil(rows.length / limit) },
      });
    } catch (e) {
      console.log(e);
      fail(res, e.message);
    }
  },

  // GET /simcard/detail?iccid= (or ?phone=)
  detail: async (req, res) => {
    try {
      const q = req.query || {};
      if (!q.iccid && !q.phone) { return fail(res, 'Send iccid or phone'); }
      const sim = await Simcard.findOne({ where: q.iccid ? { iccid: String(q.iccid).replace(/\D/g, '') } : { phone: String(q.phone).trim() }, raw: true });
      if (!sim) { return fail(res, 'SIM card not found', 404); }
      res.status(200).json({ success: true, message: 'Successfull', data: { ...sim, devices: devicesFor(sim.iccid, await devicesWithIccid()) } });
    } catch (e) {
      console.log(e);
      fail(res, e.message);
    }
  },

  // DELETE /simcard/delete?iccid= : removes the line from the table (devices keep their data)
  delete: async (req, res) => {
    try {
      const iccid = String((req.query && req.query.iccid) || (req.body && req.body.iccid) || '').replace(/\D/g, '');
      if (!iccid) { return fail(res, 'iccid is required'); }
      const n = await Simcard.destroy({ where: { iccid } });
      if (!n) { return fail(res, 'SIM card not found', 404); }
      res.status(200).json({ success: true, message: 'SIM card removed', data: {} });
    } catch (e) {
      console.log(e);
      fail(res, e.message);
    }
  },
};
