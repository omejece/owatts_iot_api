// OpenAPI 3 description of the iot2 API.
// Served by app.js at /api-docs (Swagger UI) and /api-docs/openapi.json (raw spec).
// `npm run openapi` writes docs/openapi.json for importing into Postman, Insomnia or Swagger Editor.
//
// When you add or change a route in routes/web.js or routes/api.js, update it here too.

// ---------- helpers ----------

const str = (description, extra) => Object.assign({ type: 'string', description }, extra);
const int = (description, extra) => Object.assign({ type: 'integer', description }, extra);
const num = (description, extra) => Object.assign({ type: 'number', description }, extra);
const imei = (extra) => str('Device IMEI', Object.assign({ example: '202011000690' }, extra));
const date = (description, example) => str(description, { format: 'date', example: example || '2026-12-01' });

// Query parameter. `required` defaults to false.
const q = (name, schema, required) => ({ name, in: 'query', required: !!required, schema, description: schema.description });
const p = (name, schema) => ({ name, in: 'path', required: true, schema, description: schema.description });

// JSON request body from { field: schema } plus a list of required fields.
function body(props, required, example) {
  const schema = { type: 'object', properties: props };
  if (required && required.length) schema.required = required;
  const content = { 'application/json': { schema } };
  if (example) content['application/json'].example = example;
  return { required: true, content };
}

const ok = (description, dataSchema, extra) => ({
  description: description || 'Success',
  content: { 'application/json': { schema: envelope(dataSchema, extra) } },
});
function envelope(dataSchema, extra) {
  const props = {
    success: { type: 'boolean', example: true },
    message: { type: 'string', example: 'successfull' },
    data: dataSchema || {},
  };
  return { type: 'object', properties: Object.assign(props, extra || {}) };
}
const ref = (name) => ({ $ref: '#/components/schemas/' + name });
const list = (schema) => ({ type: 'array', items: schema });
const err = (description) => ({ $ref: '#/components/responses/' + description });

// Common error responses per auth type.
const ADMIN_ERRORS = { 400: err('BadRequest'), 403: err('AdminForbidden') };
const MERCHANT_ERRORS = { 400: err('BadRequest'), 401: err('MerchantUnauthenticated') };
const OPEN_ERRORS = { 400: err('BadRequest') };

// Build one operation. `auth` is 'admin', 'merchant' or 'none'.
function op(auth, tag, summary, opts) {
  opts = opts || {};
  const o = { tags: [tag], summary };
  if (opts.description) o.description = opts.description;
  if (opts.operationId) o.operationId = opts.operationId;
  if (opts.params) o.parameters = opts.params;
  if (opts.body) o.requestBody = opts.body;
  const errors = auth === 'admin' ? ADMIN_ERRORS : auth === 'merchant' ? MERCHANT_ERRORS : OPEN_ERRORS;
  o.responses = Object.assign({ 200: opts.ok || ok() }, errors, opts.responses || {});
  if (auth === 'admin') o.security = [{ adminBearer: [] }];
  else if (auth === 'merchant') o.security = [{ merchantToken: [] }];
  else {
    o.security = [];
    o.description = (o.description ? o.description + '\n\n' : '') + '**No authentication is required for this endpoint.**';
  }
  if (opts.deprecated) o.deprecated = true;
  return o;
}

// ---------- shared pieces ----------

const paginationParams = [
  q('page', int('Page number, starting at 1. Send `page` or `limit` to turn pagination on.', { minimum: 1, example: 1 })),
  q('limit', int('Items per page (default 20, max 100).', { minimum: 1, maximum: 100, example: 20 })),
];

const deviceWriteProps = {
  imei: imei(),
  block_reference: str('Reference (UUID) of the block the device belongs to', { example: '8a671baf-9ace-478b-83ac-7b94490817f1' }),
  ip_address: str('Device IP address (inverters / networked devices)'),
  port: str('Device port'),
  ssid: str('Wi-Fi SSID the device uses'),
  password: str('Wi-Fi password the device uses'),
  device_link_imei: str('IMEI of a linked device, if any'),
  size: str('Size / rating of the device'),
  capacity: str('Capacity (e.g. gas cylinder size)'),
  longitude: str('Longitude'),
  latitude: str('Latitude'),
  number_of_slaves: int('Number of slave meters (splitters)'),
  address: str('Installation address'),
};
const deviceUpdateProps = Object.assign({}, deviceWriteProps, {
  cons_at_no_load: num('Generator: fuel consumption at no load'),
  fuel_cost_per_litre: num('Generator: fuel cost per litre'),
  fuel_cons_rate: num('Generator: fuel consumption rate'),
});
delete deviceUpdateProps.port;

const imeiBody = body({ imei: imei() }, ['imei'], { imei: '202011000690' });

// ---------- paths ----------

const A = '/api/v2/admin';
const M = '/api/v2';
const paths = {};
const add = (path, method, operation) => { (paths[path] = paths[path] || {})[method] = operation; };

// ===== Admin: auth =====
add(A + '/login', 'post', op('none', 'Admin: Auth', 'Log in as admin', {
  operationId: 'adminLogin',
  description: 'Returns a JWT valid for **2 hours**. Send it on every admin request as `Authorization: Bearer <token>`. In Swagger UI, click **Authorize** and paste the token into `adminBearer`.',
  body: body({ email: str('Admin email', { format: 'email' }), password: str('Admin password', { format: 'password' }) }, ['email', 'password'],
    { email: 'admin@example.com', password: '********' }),
  ok: ok('Logged in', { type: 'object', properties: { token: str('JWT for the Authorization header') } }, { message: { type: 'string', example: 'Success ' } }),
  responses: { 400: { description: '`Invalid email ` or `invalid password `', content: { 'application/json': { schema: ref('Error') } } } },
}));

// ===== Admin: device types =====
const deviceTypeProps = { name: str('Name', { example: 'Prepaid meter' }), description: str('Description') };
add(A + '/device_type/store', 'post', op('admin', 'Admin: Device types', 'Create a device type', { body: body(deviceTypeProps, ['name']) }));
add(A + '/device_type/update', 'put', op('admin', 'Admin: Device types', 'Update a device type', {
  body: body(Object.assign({ device_type_no: int('Device type number to update') }, deviceTypeProps), ['device_type_no']),
}));
add(A + '/device_type/delete', 'delete', op('admin', 'Admin: Device types', 'Delete a device type', { body: body({ device_type_id: int('Device type id') }, ['device_type_id']) }));
add(A + '/device_type/detail', 'get', op('admin', 'Admin: Device types', 'Get one device type', { params: [q('device_type_no', int('Device type number'), true)], ok: ok(null, ref('DeviceType')) }));
add(A + '/device_type/read', 'get', op('admin', 'Admin: Device types', 'List device types', { ok: ok(null, list(ref('DeviceType'))) }));

// ===== Admin: merchants =====
const merchantProps = { name: str('Merchant name'), address: str('Address') };
add(A + '/merchant/store', 'post', op('admin', 'Admin: Merchants', 'Create a merchant', {
  description: 'Creates the merchant and its API `token` (used by the merchant API in the `token` header).',
  body: body(merchantProps, ['name']), ok: ok('Created', ref('Merchant')),
}));
add(A + '/merchant/update', 'put', op('admin', 'Admin: Merchants', 'Update a merchant', { body: body(Object.assign({ id: int('Merchant id') }, merchantProps), ['id']) }));
add(A + '/merchant/delete', 'delete', op('admin', 'Admin: Merchants', 'Delete a merchant', { body: body({ id: int('Merchant id') }, ['id']) }));
add(A + '/merchant/read', 'get', op('admin', 'Admin: Merchants', 'List merchants', { ok: ok(null, list(ref('Merchant'))) }));
add(A + '/merchant/detail', 'get', op('admin', 'Admin: Merchants', 'Get one merchant', { params: [q('id', int('Merchant id'), true)], ok: ok(null, ref('Merchant')) }));
add(A + '/merchant/search', 'get', op('admin', 'Admin: Merchants', 'Search merchants by name', { params: [q('name', str('Part of the merchant name'), true)], ok: ok(null, list(ref('Merchant'))) }));

// ===== Admin: device list (registered IMEIs) =====
const deviceListProps = {
  imei: imei(),
  device_type: int('Device type number (see `GET /device_type/read`). 1 = prepaid meter.', { example: 1 }),
  meter_type: str('Meter type (prepaid meters)'),
  simcard_phone: str('Phone number of the SIM card in the device, 7 to 15 digits, optional leading +. Saved in the device\'s data as `data.simcard_phone`. On update: "" or null clears it; leave it out to keep it.', { example: '+2348031234567' }),
};
const DL = 'Admin: Device list (stock)';
add(A + '/device_list/store', 'post', op('admin', DL, 'Register an IMEI in the device list', {
  description: 'A device must be in the device list before it can be added with `/device/store`. `simcard_phone` is copied into the device\'s `data.simcard_phone` when the device is added (or straight away if it already exists).',
  body: body(deviceListProps, ['imei', 'device_type']),
}));
add(A + '/device_list/update', 'put', op('admin', DL, 'Update a device-list entry', { body: body(Object.assign({ status: int('Status') }, deviceListProps), ['imei']) }));
add(A + '/device_list/delete', 'delete', op('admin', DL, 'Remove an IMEI from the device list', { params: [q('imei', imei(), true)] }));
add(A + '/device_list/read', 'get', op('admin', DL, 'List the device list', { ok: ok(null, list(ref('DeviceListEntry'))) }));
add(A + '/device_list/detail', 'get', op('admin', DL, 'Get one device-list entry', { params: [q('imei', imei(), true)], ok: ok(null, ref('DeviceListEntry')) }));
add(A + '/device_list/search', 'get', op('admin', DL, 'Search the device list by IMEI', { params: [q('imei', imei({ description: 'Part of the IMEI' }), true)], ok: ok(null, list(ref('DeviceListEntry'))) }));

// ---------- SIM card lines ----------
const SIM = 'Admin: SIM cards';
const simcardProps = {
  id: int(''),
  iccid: str('ICCID (simNumber)', { example: '89234010004813456273' }),
  phone: str('Phone number (publicIdentifier), local form', { example: '09031260158' }),
  business_type: str('', { example: 'Postpaid', nullable: true }),
  name: str('', { example: 'ONEWATTSOLAR LINE', nullable: true }),
  billing_account: str('', { example: '3439595081', nullable: true }),
  status: str('', { example: 'active', nullable: true }),
  devices: { type: 'array', items: { type: 'string' }, description: 'IMEIs of the devices that reported this SIM\'s ICCID' },
};
add(A + '/simcard/upload', 'post', op('admin', SIM, 'Upload the SIM line list (Excel)', {
  description: 'Upload the network\'s line list as an `.xlsx` file (max 10 MB), in the form field `file`. The sheet is found by its header row, which must have `publicIdentifier` (phone number) and `simNumber` (ICCID); `businessType`, `name`, `billingAccount` and `status` are saved too when present.\n\n' +
    'New ICCIDs are added and known ones updated; nothing is deleted. Phone numbers are saved in the local 11-digit form (`9031260158` → `09031260158`). Rows with a bad ICCID or phone number are skipped and listed in `skipped`.\n\n' +
    'Unless `apply_to_devices` is `false`, each phone number is also copied into `data.simcard_phone` of the devices that reported that ICCID.',
  body: { required: true, content: { 'multipart/form-data': { schema: { type: 'object', required: ['file'], properties: { file: { type: 'string', format: 'binary', description: '.xlsx file' }, apply_to_devices: { type: 'string', enum: ['true', 'false'], default: 'true' } } } } } },
}));
add(A + '/simcard/read', 'get', op('admin', SIM, 'List SIM card lines', {
  params: [q('search', str('Part of the ICCID or phone number')), q('status', str('e.g. active')), q('in_use', str('`yes`: only SIMs a device reported; `no`: only SIMs no device reported', { enum: ['yes', 'no'] })), q('page', int('Page, from 1', { example: 1 })), q('limit', int('Rows per page (default 50, max 1000)', { example: 50 }))],
  ok: ok(null, list({ type: 'object', properties: simcardProps })),
}));
add(A + '/simcard/detail', 'get', op('admin', SIM, 'Get one SIM card line', { params: [q('iccid', str('ICCID')), q('phone', str('Phone number'))], ok: ok(null, { type: 'object', properties: simcardProps }) }));
add(A + '/simcard/delete', 'delete', op('admin', SIM, 'Remove a SIM card line', { description: 'Devices keep the phone number already copied into their data.', params: [q('iccid', str('ICCID'), true)] }));

// ===== Admin: blocks =====
const blockProps = {
  merchant: int('Id of the merchant that owns the block'),
  name: str('Block name', { example: 'Ikeja City Mall' }),
  address: str('Address'),
  capacity: str('Capacity'),
  latitude: str('Latitude'),
  longitude: str('Longitude'),
};
add(A + '/block/store', 'post', op('admin', 'Admin: Blocks', 'Create a block', { body: body(blockProps, ['merchant', 'name']), ok: ok('Created', ref('Block')) }));
add(A + '/block/update', 'put', op('admin', 'Admin: Blocks', 'Update a block', {
  description: 'The block is found by `reference`. Send `merchant` to move it to another merchant: every meter in the block (and its device-list entry) moves with it, in one transaction, and `data.moved_meters` lists their IMEIs. Fields left out keep their current value.',
  body: body(Object.assign({ reference: str('Block reference (UUID)') }, blockProps), ['reference']),
}));
add(A + '/block/delete', 'delete', op('admin', 'Admin: Blocks', 'Delete a block', { body: body({ reference: str('Block reference (UUID)') }, ['reference']) }));
const bulkDeleteOp = (method) => op('admin', 'Admin: Blocks', 'Delete many blocks at once', {
  description: 'Blocks that still have devices are **not** deleted; they come back in `skipped`. Unknown ids come back in `not_found`. Everything runs in one transaction. Up to 500 ids.' +
    (method === 'delete' ? '\n\nSame as `POST /block/bulk_delete`; prefer POST, since some proxies drop the body of a DELETE.' : ''),
  body: body({ ids: { oneOf: [list({ type: 'integer' }), { type: 'string', example: '12,15,18' }], description: 'Block ids, as a list or comma-separated text' } }, ['ids'], { ids: [12, 15, 18] }),
  ok: ok('Result (also 200 when some were skipped or not found)', ref('BulkDeleteResult')),
});
add(A + '/block/bulk_delete', 'post', bulkDeleteOp('post'));
add(A + '/block/bulk_delete', 'delete', bulkDeleteOp('delete'));
add(A + '/block/detail', 'get', op('admin', 'Admin: Blocks', 'Get one block (with device_count and merchant)', { params: [q('reference', str('Block reference (UUID)'), true)], ok: ok(null, ref('Block')) }));
add(A + '/block/read', 'get', op('admin', 'Admin: Blocks', 'List blocks (with device_count)', { params: [q('merchant_id', int('Only blocks of this merchant'))], ok: ok(null, list(ref('Block'))) }));
add(A + '/block/search', 'get', op('admin', 'Admin: Blocks', 'Search blocks by reference', {
  params: [q('reference', str('Part of the block reference'), true), q('merchant', int('Only blocks of this merchant'))], ok: ok(null, list(ref('Block'))),
}));
add(A + '/block/devices', 'get', op('admin', 'Admin: Blocks', 'List the devices in a block', { params: [q('reference', str('Block reference (UUID)'), true)], ok: ok(null, list(ref('Device'))) }));

// ===== Admin: devices =====
const DV = 'Admin: Devices';
add(A + '/device/store', 'post', op('admin', DV, 'Add a device', {
  description: 'The IMEI must already be in the device list (`/device_list/store`). The device type comes from the device list.',
  body: body(Object.assign({ merchant: int('Merchant id that owns the device') }, deviceWriteProps), ['imei', 'block_reference', 'merchant']),
  ok: ok('Created', ref('Device')),
}));
add(A + '/device/update', 'put', op('admin', DV, 'Update a device', {
  description: 'Send only the fields you want to change, plus `imei`.',
  body: body(Object.assign({ device_type: int('Device type (informational; the stored type is used)') }, deviceUpdateProps), ['imei']),
}));
add(A + '/device/delete', 'delete', op('admin', DV, 'Delete a device', { body: imeiBody }));
add(A + '/device/read', 'get', op('admin', DV, 'List devices (paginated)', {
  description: 'Without `page`/`limit` all devices are returned (pagination meta still included). See docs/admin-device-pagination.md.',
  params: paginationParams.concat([
    q('merchant_id', int('Filter by merchant')),
    q('block_id', int('Filter by block')),
    q('device_type', int('Filter by device type (1 = prepaid meter)')),
  ]),
  ok: ok(null, list(ref('Device')), { pagination: ref('Pagination') }),
}));
add(A + '/device/search', 'get', op('admin', DV, 'Search devices by IMEI (paginated)', {
  params: [q('q', str('Part of the IMEI (or use `imei`)')), q('imei', str('Same as `q`'))].concat(paginationParams, [
    q('merchant_id', int('Filter by merchant')),
    q('block_id', int('Filter by block')),
    q('device_type', int('Filter by device type')),
  ]),
  ok: ok(null, list(ref('Device')), { pagination: ref('Pagination') }),
}));
add(A + '/device/detail', 'get', op('admin', DV, 'Get one device (with consToday, blockPowerMix, and command_status for prepaid meters)', {
  description: '`consToday` is the energy the device has used today in **kWh** (Lagos date, resets at midnight Lagos time).\n\n' +
    '`blockPowerMix` is the block\'s current grid / solar / generator / battery percentages.\n\n' +
    'For prepaid meters (`device_type` 1) the response also includes `command_status`: the latest ON/OFF command and the last 5. See docs/admin-meter-command-status.md.',
  params: [q('imei', imei(), true)],
  ok: ok(null, { allOf: [ref('Device'), { type: 'object', properties: {
    consToday: num('kWh used today (Lagos date). 0 if nothing recorded yet today; null if it could not be read.', { nullable: true, example: 12.345 }),
    blockPowerMix: {
      type: 'object',
      description: 'Where the power in the device\'s block comes from right now, in percent, from the block\'s energy-source monitor. ' +
        'With no monitor (`monitored: false`) it is reported as 100% grid, which is also how consumption is counted.',
      properties: {
        grid: num('Grid %', { example: 40 }),
        solar: num('Solar %', { example: 55 }),
        generator: num('Generator %', { example: 0 }),
        battery: num('Battery %', { example: 5 }),
        monitored: { type: 'boolean', description: 'true when the block has an energy-source monitor reporting these values' },
      },
    },
    command_status: ref('CommandStatus'),
  } }] }),
}));
add(A + '/device/turn_on', 'put', op('admin', DV, 'Turn a prepaid meter on', {
  description: 'Queues an ON command for the meter. Refused with **409** if the meter is disabled. A 200 means *queued*; poll `/device/detail` until `command_status.latest.in_progress` is false.',
  body: imeiBody, ok: ok('Queued', { type: 'object', properties: { command: ref('MeterCommand') } }),
  responses: { 404: err('InvalidImei'), 409: err('MeterDisabled') },
}));
add(A + '/device/turn_off', 'put', op('admin', DV, 'Turn a prepaid meter off', {
  description: 'Queues an OFF command. Refused with **409** if the meter is disabled.',
  body: imeiBody, ok: ok('Queued', { type: 'object', properties: { command: ref('MeterCommand') } }),
  responses: { 404: err('InvalidImei'), 409: err('MeterDisabled') },
}));
add(A + '/device/disable', 'put', op('admin', DV, 'Disable (lock) a meter', {
  description: 'Turns the meter off and locks it: nobody can turn it on or off until it is enabled.',
  body: imeiBody, responses: { 401: err('NotAuthorizedDevice') },
}));
add(A + '/device/enable', 'put', op('admin', DV, 'Enable (unlock) a meter', {
  description: 'Unlocks the meter and turns it on.',
  body: imeiBody, responses: { 401: err('NotAuthorizedDevice') },
}));
add(A + '/device/move_block', 'put', op('admin', DV, 'Move meters to another block', {
  description: 'Moves many meters in one transaction. Each moved meter also takes the merchant that owns the target block. See docs/admin-move-meters.md.',
  body: body({
    imeis: { oneOf: [{ type: 'string' }, list({ type: 'string' })], description: 'IMEIs, comma-separated or a list (max 500)', example: '6125050001,6125050002' },
    block_reference: str('Target block reference (or send block_id)'),
    block_id: int('Target block id (instead of block_reference)'),
    from_block_reference: str('Only move meters currently in this block'),
    from_block_id: int('Only move meters currently in this block (id)'),
  }, ['imeis'], { imeis: '6125050001,6125050002', block_reference: 'fd31c466-0588-4d8f-b7c7-139754ee99e6' }),
  ok: ok('Result (also 200 when some were skipped or not found)', ref('MoveResult')),
}));
add(A + '/device/recharge', 'post', op('admin', DV, 'Recharge units on a meter', {
  body: body({ imei: imei(), recharged_unit: num('Units to add', { example: 50 }) }, ['imei', 'recharged_unit']),
}));
add(A + '/refill_gas', 'post', op('admin', DV, 'Record a gas refill', { body: imeiBody }));
add(A + '/set_dynamic_k', 'put', op('admin', DV, 'Set a device\'s dynamic K value', { body: body({ imei: imei(), dynamicK: num('Dynamic K value') }, ['imei', 'dynamicK']) }));
add(A + '/webhook/kike_ai', 'post', op('admin', DV, 'Save Kike AI webhook data on a device', {
  body: body({
    imei: imei(), report: str('Report'), balance: num('Balance'), quantity: num('Quantity'), unit: str('Unit'),
    recharged_at: str('Recharge time', { format: 'date-time' }),
  }, ['imei']),
}));
add(A + '/devicelog/{imei}', 'post', op('admin', DV, 'Raw data logs of a device', { params: [p('imei', imei())], ok: ok(null, list({ type: 'object' })) }));
add(A + '/devicelog/{imei}/{sessionId}', 'post', op('admin', DV, 'Raw data logs of one device session', {
  params: [p('imei', imei()), p('sessionId', str('Session id'))], ok: ok(null, list({ type: 'object' })),
}));

// ===== Admin: device settings =====
add(A + '/device_setting/store', 'post', op('admin', 'Admin: Device settings', 'Create or update a device setting', {
  body: body({ imei: imei(), data: { type: 'object', description: 'Settings object' } }, ['imei', 'data']),
}));
add(A + '/device_setting/delete', 'delete', op('admin', 'Admin: Device settings', 'Delete a device setting', { params: [q('imei', imei(), true)] }));
add(A + '/device_setting/detail', 'get', op('admin', 'Admin: Device settings', 'Get a device setting', { params: [q('imei', imei(), true)] }));

// ===== Admin: alarms =====
add(A + '/alarm/update', 'put', op('admin', 'Admin: Alarms', 'Mark an alarm as handled', { body: body({ id: int('Alarm id') }, ['id']) }));
add(A + '/alarm/activealarm', 'get', op('admin', 'Admin: Alarms', 'Active alarms of a device', { params: [q('imei', imei(), true)] }));
add(A + '/alarm/inactivealarm', 'get', op('admin', 'Admin: Alarms', 'Inactive alarms of a device', { params: [q('imei', imei(), true)] }));
add(A + '/alarm/read', 'get', op('admin', 'Admin: Alarms', 'Alarms in a date range', { params: [q('from', date('From date'), true), q('to', date('To date'), true)] }));

// ===== Admin: consumption =====
const C = 'Admin: Consumption';
const reportParams = [
  q('report_type', int('1 = whole year (by month), 2 = one month (by day)', { enum: [1, 2] }), true),
  q('year', int('Year', { example: 2026 }), true),
  q('month', int('Month 1-12 (report_type 2)', { minimum: 1, maximum: 12 })),
  q('merchant_id', int('Merchant id')),
  q('block_id', int('Block id')),
];
add(A + '/consumption/detail', 'get', op('admin', C, 'Consumption report for a device', { params: [q('imei', imei(), true)].concat(reportParams) }));
add(A + '/consumption/read', 'get', op('admin', C, 'Daily consumption of all devices', { params: [q('date', date('Day'), true), q('merchant_id', int('Merchant id')), q('block_id', int('Block id'))] }));
add(A + '/consumption/single_consumption', 'get', op('admin', C, 'One device\'s consumption on a day', { params: [q('imei', imei(), true), q('date', date('Day'), true)] }));
add(A + '/consumption/all_consumption', 'get', op('admin', C, 'All daily consumption', { params: [q('date', date('Day'), true), q('merchant_id', int('Merchant id')), q('block_id', int('Block id')), q('device_type', int('Device type'))] }));
add(A + '/yearly_consumption', 'get', op('none', C, 'Yearly consumption', { params: [q('year', int('Year'), true), q('imei', imei()), q('block_id', int('Block id'))] }));
add(A + '/range_consumption', 'get', op('none', C, 'Consumption between two dates', {
  params: [q('fromDate', date('From'), true), q('toDate', date('To'), true), q('imei', imei()), q('block_id', int('Block id'))],
}));
add(A + '/get_sum_consumption_by_date', 'get', op('none', C, 'Summed consumption between two dates', { params: [q('fromDate', date('From'), true), q('toDate', date('To'), true)] }));
add(A + '/reconcile_cons', 'post', op('none', C, 'Reconcile consumption with OWatts', {
  description: 'Maintenance endpoint, protected by a password in the body.',
  body: body({ password: str('Maintenance password', { format: 'password' }), start: date('Start'), end: date('End') }, ['password', 'start', 'end']),
  responses: { 403: { description: 'Wrong password' }, 500: { description: 'Remote API failed' } },
}));
add(A + '/remove_error_cons', 'post', op('none', C, 'Remove erroneous consumption records', {
  description: 'Maintenance endpoint, protected by a password in the body.',
  body: body({ password: str('Maintenance password', { format: 'password' }), start: date('Start'), end: date('End') }, ['password', 'start', 'end']),
  responses: { 403: { description: 'Wrong password' }, 500: { description: 'Remote API failed' } },
}));
add(A + '/bypass_suspect', 'get', op('none', C, 'Meters suspected of bypass', { params: [q('date_taken', date('Day'), true)] }));

const BC = 'Admin: Block consumption';
add(A + '/block_consumption/detail', 'get', op('none', BC, 'Consumption report for a block', { params: reportParams }));
add(A + '/block_consumption/read', 'get', op('none', BC, 'Daily block consumption', { params: [q('date', date('Day'), true), q('merchant_id', int('Merchant id')), q('block_id', int('Block id'))] }));
add(A + '/block_consumption/single_consumption', 'get', op('none', BC, 'One block\'s consumption on a day', { params: [q('reference', str('Block reference'), true), q('date', date('Day'), true)] }));
add(A + '/block_consumption/all_consumption', 'get', op('none', BC, 'All daily block consumption', { params: [q('date', date('Day'), true), q('merchant_id', int('Merchant id')), q('block_id', int('Block id'))] }));

// ===== Admin: generator / inverter / splitter / Kike =====
const G = 'Admin: Generators';
const genDay = [q('imei', imei(), true), q('date_taken', date('Day'), true)];
const genRange = [q('imei', imei(), true), q('date_from', date('From'), true), q('date_to', date('To'), true)];
add(A + '/generator_runtime', 'get', op('admin', G, 'Generator runtime on a day', { params: genDay }));
add(A + '/generator_runtimes', 'get', op('admin', G, 'Generator runtimes in a range', { params: genRange }));
add(A + '/generator_log', 'get', op('admin', G, 'Generator log on a day', { params: genDay }));
add(A + '/generator_logs', 'get', op('admin', G, 'Generator logs in a range', { params: genRange }));
add(A + '/gen_start_times', 'get', op('none', G, 'Generator start times on a day', { params: [q('date_taken', date('Day'), true)] }));
add(A + '/gen_logs', 'get', op('none', G, 'Generator start times on a day (alias of gen_start_times)', { params: [q('date_taken', date('Day'), true)] }));

const I = 'Admin: Inverters';
const modeBody = body({ imei: imei(), mode: int('1 = enable / on, 0 = disable / off', { enum: [0, 1] }) }, ['imei', 'mode']);
add(A + '/ac_charge_enable', 'put', op('none', I, 'Enable or disable AC charging on an inverter', { body: modeBody, responses: { 401: err('NotAuthorizedDevice') } }));
add(A + '/power_inverter', 'put', op('none', I, 'Power an inverter on or off', { body: modeBody, responses: { 401: err('NotAuthorizedDevice') } }));
add(A + '/inverter_logs', 'get', op('none', I, 'Inverter logs in a range', { params: [q('imei', imei(), true), q('from', date('From'), true), q('to', date('To'), true)] }));

const S = 'Admin: Splitters';
const pointBody = body({ imei: str('Splitter terminal IMEI (starts with 250; the last 2 digits are the terminal point)', { example: '250010000101' }), point: int('Terminal point number') }, ['imei']);
add(A + '/onn_splitter_point', 'put', op('none', S, 'Turn one splitter terminal on', { body: pointBody, responses: { 401: err('NotAuthorizedDevice') } }));
add(A + '/off_splitter_point', 'put', op('none', S, 'Turn one splitter terminal off', { body: pointBody, responses: { 401: err('NotAuthorizedDevice') } }));
add(A + '/onn_all_splitter_point', 'put', op('none', S, 'Turn all terminals of a splitter on', { body: imeiBody, responses: { 401: err('NotAuthorizedDevice') } }));
add(A + '/off_all_splitter_point', 'put', op('none', S, 'Turn all terminals of a splitter off', { body: imeiBody, responses: { 401: err('NotAuthorizedDevice') } }));

const K = 'Admin: Kike cookers';
add(A + '/setKikeCookingTime', 'put', op('none', K, 'Set a cooking timer', { body: body({ imei: imei(), cookTime: num('Cooking time in minutes', { example: 30 }) }, ['imei', 'cookTime']) }));
add(A + '/cancelKikeCookingTime', 'put', op('none', K, 'Cancel the cooking timer', { body: imeiBody }));
add(A + '/resetkike', 'put', op('none', K, 'Reset a Kike cooker', { body: imeiBody }));
add(A + '/resetkike', 'post', op('none', K, 'Reset a Kike cooker (POST form)', { body: imeiBody }));

// ===== Merchant API =====
const MB = 'Merchant: Blocks';
add(M + '/block/store', 'post', op('merchant', MB, 'Create a block', {
  body: body({ name: blockProps.name, address: blockProps.address, capacity: blockProps.capacity, latitude: blockProps.latitude, longitude: blockProps.longitude }, ['name']),
  ok: ok('Created', ref('Block')),
}));
add(M + '/block/update', 'put', op('merchant', MB, 'Update a block', { body: body({ reference: str('Block reference'), capacity: str('Capacity') }, ['reference']) }));
add(M + '/block/delete', 'delete', op('merchant', MB, 'Delete a block', { body: body({ reference: str('Block reference') }, ['reference']) }));
add(M + '/block/detail', 'get', op('merchant', MB, 'Get one block', { params: [q('reference', str('Block reference'), true)], ok: ok(null, ref('Block')) }));
add(M + '/block/read', 'get', op('merchant', MB, 'List my blocks', { ok: ok(null, list(ref('Block'))) }));
add(M + '/block/search', 'get', op('merchant', MB, 'Search my blocks by reference', { params: [q('reference', str('Part of the reference'), true)], ok: ok(null, list(ref('Block'))) }));

const MD = 'Merchant: Devices';
add(M + '/device_type/detail', 'get', op('merchant', MD, 'Get one device type', { params: [q('device_type_no', int('Device type number'), true)], ok: ok(null, ref('DeviceType')) }));
add(M + '/device_type/read', 'get', op('merchant', MD, 'List device types', { ok: ok(null, list(ref('DeviceType'))) }));
add(M + '/device/store', 'post', op('merchant', MD, 'Add a device to one of my blocks', { body: body(deviceWriteProps, ['imei', 'block_reference']), ok: ok('Created', ref('Device')) }));
add(M + '/device/update', 'put', op('merchant', MD, 'Update one of my devices', { body: body(deviceUpdateProps, ['imei']) }));
add(M + '/device/delete', 'delete', op('merchant', MD, 'Delete one of my devices', { body: imeiBody }));
add(M + '/device/read', 'get', op('merchant', MD, 'List my devices', { ok: ok(null, list(ref('Device'))) }));
add(M + '/device/detail', 'get', op('merchant', MD, 'Get one of my devices', { params: [q('imei', imei(), true)], ok: ok(null, ref('Device')) }));
add(M + '/device/search', 'get', op('merchant', MD, 'Search my devices by IMEI', { params: [q('imei', imei({ description: 'Part of the IMEI' }), true)], ok: ok(null, list(ref('Device'))) }));
add(M + '/device/recharge', 'post', op('merchant', MD, 'Recharge units on a meter', { body: body({ imei: imei(), recharged_unit: num('Units to add', { example: 50 }) }, ['imei', 'recharged_unit']) }));
add(M + '/device/disable', 'put', op('merchant', MD, 'Disable (lock) a meter', { description: 'Turns the meter off and locks it until enabled.', body: imeiBody, responses: { 401: err('NotAuthorizedDevice') } }));
add(M + '/device/enable', 'put', op('merchant', MD, 'Enable (unlock) a meter', { description: 'Unlocks the meter and turns it on.', body: imeiBody, responses: { 401: err('NotAuthorizedDevice') } }));
add(M + '/refill_gas', 'post', op('merchant', MD, 'Record a gas refill', { body: imeiBody }));
add(M + '/set_dynamic_k', 'put', op('merchant', MD, 'Set a device\'s dynamic K value', { body: body({ imei: imei(), dynamicK: num('Dynamic K value') }, ['imei', 'dynamicK']) }));
add(M + '/webhook/kike_ai', 'post', op('merchant', MD, 'Save Kike AI webhook data on a device', {
  body: body({ imei: imei(), report: str('Report'), balance: num('Balance'), quantity: num('Quantity'), unit: str('Unit'), recharged_at: str('Recharge time', { format: 'date-time' }) }, ['imei']),
}));
add(M + '/devicelog/{imei}', 'post', op('merchant', MD, 'Raw data logs of a device', { params: [p('imei', imei())], ok: ok(null, list({ type: 'object' })) }));
add(M + '/devicelog/{imei}/{sessionId}', 'post', op('merchant', MD, 'Raw data logs of one device session', { params: [p('imei', imei()), p('sessionId', str('Session id'))], ok: ok(null, list({ type: 'object' })) }));

add(M + '/device_setting/store', 'post', op('merchant', 'Merchant: Device settings', 'Create or update a device setting', { body: body({ imei: imei(), data: { type: 'object' } }, ['imei', 'data']) }));
add(M + '/device_setting/delete', 'delete', op('merchant', 'Merchant: Device settings', 'Delete a device setting', { params: [q('imei', imei(), true)] }));
add(M + '/device_setting/detail', 'get', op('merchant', 'Merchant: Device settings', 'Get a device setting', { params: [q('imei', imei(), true)] }));

const MA = 'Merchant: Alarms';
add(M + '/alarm/update', 'put', op('merchant', MA, 'Mark an alarm as handled', { body: body({ id: int('Alarm id') }, ['id']) }));
add(M + '/alarm/activealarm', 'get', op('merchant', MA, 'Active alarms of a device', { params: [q('imei', imei(), true)] }));
add(M + '/alarm/inactivealarm', 'get', op('merchant', MA, 'Inactive alarms of a device', { params: [q('imei', imei(), true)] }));
add(M + '/alarm/read', 'get', op('merchant', MA, 'Alarms in a date range', { params: [q('from', date('From'), true), q('to', date('To'), true), q('imei', imei())] }));

const MC = 'Merchant: Consumption';
const mReport = [
  q('report_type', int('1 = whole year (by month), 2 = one month (by day)', { enum: [1, 2] }), true),
  q('year', int('Year', { example: 2026 }), true),
  q('month', int('Month 1-12 (report_type 2)', { minimum: 1, maximum: 12 })),
];
add(M + '/consumption/detail', 'get', op('merchant', MC, 'Consumption report for a device', { params: [q('imei', imei(), true)].concat(mReport) }));
add(M + '/consumption/read', 'get', op('merchant', MC, 'Consumption in a date range', { params: [q('from', date('From'), true), q('to', date('To'), true)] }));
add(M + '/consumption/single_consumption', 'get', op('merchant', MC, 'One device\'s consumption on a day', {
  params: [q('imei', imei(), true), q('date', date('Day'), true), q('device_type', int('Device type'))],
}));
add(M + '/consumption/all_consumption', 'get', op('merchant', MC, 'All of a merchant\'s devices\' consumption on a day', { description: 'Send `merchant_id` to choose the merchant. Without it, the merchant is the one whose API token is in the `token` header.', params: [q('date', date('Day'), true), q('device_type', int('Device type')), q('merchant_id', int('Merchant id (optional; default: the merchant of the token header)'))] }));
add(M + '/block_consumption/detail', 'get', op('merchant', MC, 'Consumption report for my blocks', { params: mReport }));
add(M + '/block_consumption/read', 'get', op('merchant', MC, 'Block consumption in a date range', { params: [q('from', date('From'), true), q('to', date('To'), true)] }));
add(M + '/block_consumption/single_consumption', 'get', op('merchant', MC, 'One block\'s consumption on a day', { params: [q('reference', str('Block reference'), true), q('date', date('Day'), true)] }));
add(M + '/block_consumption/all_consumption', 'get', op('merchant', MC, 'All my blocks\' consumption on a day', { params: [q('date', date('Day'), true)] }));

const MG = 'Merchant: Generators, cookers, inverters';
add(M + '/generator_runtime', 'get', op('merchant', MG, 'Generator runtime on a day', { params: genDay }));
add(M + '/generator_runtimes', 'get', op('merchant', MG, 'Generator runtimes in a range', { params: genRange }));
add(M + '/generator_log', 'get', op('merchant', MG, 'Generator log on a day', { params: genDay }));
add(M + '/generator_logs', 'get', op('merchant', MG, 'Generator logs in a range', { params: genRange }));
add(M + '/gen_start_times', 'get', op('merchant', MG, 'Generator start times on a day', { params: [q('date_taken', date('Day'), true)] }));
add(M + '/get_cooking_logs', 'get', op('merchant', MG, 'Cooking logs on a day', { params: [q('date_taken', date('Day'), true)] }));
add(M + '/get_cooking_logs_range', 'get', op('merchant', MG, 'Cooking logs of a device in a range', {
  params: [q('imei', imei(), true), q('startDate', date('From'), true), q('endDate', date('To'), true)],
}));
add(M + '/inverter_logs', 'get', op('merchant', MG, 'Inverter logs in a range', { params: [q('imei', imei(), true), q('from', date('From'), true), q('to', date('To'), true)] }));
add(M + '/ac_charge_enable', 'put', op('merchant', MG, 'Enable or disable AC charging on an inverter', { body: modeBody, responses: { 401: err('NotAuthorizedDevice') } }));
add(M + '/power_inverter', 'put', op('merchant', MG, 'Power an inverter on or off', { body: modeBody, responses: { 401: err('NotAuthorizedDevice') } }));
add(M + '/onn_splitter_point', 'put', op('merchant', MG, 'Turn one splitter terminal on', { body: pointBody, responses: { 401: err('NotAuthorizedDevice') } }));
add(M + '/off_splitter_point', 'put', op('merchant', MG, 'Turn one splitter terminal off', { body: pointBody, responses: { 401: err('NotAuthorizedDevice') } }));
add(M + '/onn_all_splitter_point', 'put', op('merchant', MG, 'Turn all terminals of a splitter on', { body: imeiBody, responses: { 401: err('NotAuthorizedDevice') } }));
add(M + '/off_all_splitter_point', 'put', op('merchant', MG, 'Turn all terminals of a splitter off', { body: imeiBody, responses: { 401: err('NotAuthorizedDevice') } }));
add(M + '/setKikeCookingTime', 'put', op('merchant', MG, 'Set a Kike cooking timer', { body: body({ imei: imei(), cookTime: num('Cooking time in minutes', { example: 30 }) }, ['imei', 'cookTime']) }));
add(M + '/cancelKikeCookingTime', 'put', op('merchant', MG, 'Cancel a Kike cooking timer', { body: imeiBody }));

// ---------- components ----------

const errorSchema = {
  type: 'object',
  properties: {
    success: { type: 'boolean', example: false },
    message: { description: 'Error text (some older endpoints return an error object here)', example: 'Invalid imei number' },
    data: {},
  },
};
const errorResponse = (description, example) => ({
  description,
  content: { 'application/json': { schema: ref('Error'), example: example } },
});

const commandProps = {
  id: int('Command id'),
  command: str('Command kind', { example: 'relay' }),
  action: str('ON or OFF', { enum: ['ON', 'OFF'] }),
  status: str('Queue status', { enum: ['pending', 'sent', 'acked', 'superseded', 'expired', 'failed'] }),
  status_text: str('Status in plain words, ready to show'),
  done: { type: 'boolean', description: 'true once the meter confirmed it' },
  in_progress: { type: 'boolean', description: 'true while waiting to be sent or for the meter to reply' },
  attempts: int('Times sent (gives up after 5)'),
  source: str('What queued it', { example: 'admin_off' }),
  error: { type: 'string', nullable: true },
  created_at: str('', { format: 'date-time' }),
  last_sent_at: str('', { format: 'date-time', nullable: true }),
  acked_at: str('', { format: 'date-time', nullable: true }),
  expires_at: str('', { format: 'date-time' }),
};

const components = {
  securitySchemes: {
    adminBearer: {
      type: 'http', scheme: 'bearer', bearerFormat: 'JWT',
      description: 'Admin JWT from `POST /api/v2/admin/login` (valid 2 hours).',
    },
    merchantToken: {
      type: 'apiKey', in: 'header', name: 'token',
      description: 'Merchant API token, sent in the `token` header. Every `/api/v2/...` route (not `/admin`) needs it.',
    },
  },
  schemas: {
    Error: errorSchema,
    Pagination: {
      type: 'object',
      properties: {
        page: int('Current page', { example: 1 }),
        limit: int('Items per page', { example: 20 }),
        total: int('Total items', { example: 134 }),
        total_pages: int('Total pages', { example: 7 }),
        has_next: { type: 'boolean', example: true },
        has_prev: { type: 'boolean', example: false },
      },
    },
    DeviceType: {
      type: 'object',
      properties: { id: int(''), device_type_no: int('Type number used on devices', { example: 1 }), name: str('', { example: 'Prepaid meter' }), description: str('') },
    },
    Merchant: {
      type: 'object',
      properties: { id: int(''), name: str(''), address: str(''), token: str('Merchant API token (header `token`)') },
    },
    DeviceListEntry: {
      type: 'object',
      properties: { id: int(''), imei: imei(), device_type: int(''), meter_type: str(''), status: int(''), simcard_phone: str('SIM card phone number', { nullable: true }) },
    },
    Block: {
      type: 'object',
      properties: {
        id: int('', { example: 73 }),
        name: str('', { example: 'Ikeja City Mall' }),
        reference: str('UUID used to refer to the block', { example: 'fd31c466-0588-4d8f-b7c7-139754ee99e6' }),
        merchant_id: int('Owning merchant', { example: 9 }),
        address: str(''), capacity: str(''), latitude: str(''), longitude: str(''),
        data: { type: 'object' },
        device_count: int('Number of devices in the block (admin endpoints)', { example: 3 }),
      },
    },
    Device: {
      type: 'object',
      properties: {
        id: int(''),
        imei: imei(),
        device_type: int('1 = prepaid meter; see /device_type/read', { example: 1 }),
        merchant_id: int(''),
        block_id: int(''),
        data: {
          type: 'object',
          description: 'Device state. For prepaid meters: `output` (relay last reported: 0 = on, 1 = off), `control` (wanted: 0 = on, 1 = off), `disabled` (1 = locked), `available_unit`, ' +
            '`last_online` (when the meter itself last sent data, ISO 8601 UTC, e.g. `2026-12-08T14:19:00.400Z`; API changes never update it), ...',
          additionalProperties: true,
        },
        settings: { type: 'object', additionalProperties: true },
        flags: { type: 'object', additionalProperties: true },
        createdAt: str('', { format: 'date-time' }),
        updatedAt: str('', { format: 'date-time' }),
      },
    },
    MeterCommand: { type: 'object', properties: commandProps },
    CommandStatus: {
      type: 'object', nullable: true,
      description: 'Only on prepaid meters. null if the history could not be read.',
      properties: { latest: Object.assign({ nullable: true }, ref('MeterCommand')), recent: list(ref('MeterCommand')) },
    },
    MoveResult: {
      type: 'object',
      properties: {
        target_block: { type: 'object', properties: { id: int(''), name: str(''), reference: str('') } },
        moved: list({
          type: 'object',
          properties: {
            imei: imei(), from_block_id: int(''), to_block_id: int(''),
            from_merchant_id: int(''), to_merchant_id: int(''), merchant_changed: { type: 'boolean' },
          },
        }),
        skipped: list({ type: 'object', properties: { imei: imei(), reason: str('', { example: 'already in the target block' }) } }),
        not_found: list({ type: 'string' }),
      },
    },
    BulkDeleteResult: {
      type: 'object',
      properties: {
        deleted: list({ type: 'integer' }),
        skipped: list({ type: 'object', properties: { id: int(''), name: str(''), reference: str(''), device_count: int('') } }),
        not_found: list({ type: 'integer' }),
      },
    },
  },
  responses: {
    BadRequest: errorResponse('Bad request or database error', { success: false, message: 'Invalid imei number', data: [] }),
    AdminForbidden: {
      description: 'Admin token missing (plain-text body `Forbidden`) or invalid / expired (JSON `Invalid token`). Log in again.',
      content: {
        'application/json': { schema: ref('Error'), example: { success: false, message: 'Invalid token', data: {} } },
        'text/plain': { schema: { type: 'string', example: 'Forbidden' } },
      },
    },
    MerchantUnauthenticated: errorResponse('Missing or invalid merchant `token` header', { success: false, message: 'unauthenticated', data: {} }),
    InvalidImei: errorResponse('No device with this IMEI', { success: false, message: 'Invalid imei number' }),
    MeterDisabled: errorResponse('The meter is disabled (locked). Enable it first.', { success: false, message: 'Meter is disabled. Enable it before turning it on or off.', data: { disabled: 1 } }),
    NotAuthorizedDevice: errorResponse('No such device (or not yours)', { success: false, message: 'Not authorized' }),
  },
};

// Tag order in the UI.
const tagNames = [];
Object.values(paths).forEach(ops => Object.values(ops).forEach(o => { if (!tagNames.includes(o.tags[0])) tagNames.push(o.tags[0]); }));

module.exports = {
  openapi: '3.0.3',
  info: {
    title: 'OneWatt IoT API (iot2)',
    version: '2.0.0',
    description: [
      'API for OneWatt meters and devices: prepaid meters, splitters, generators, inverters, gas and Kike cookers.',
      '',
      '## Two APIs',
      '- **Admin API**: `/api/v2/admin/...`. Log in with `POST /api/v2/admin/login`, then send `Authorization: Bearer <token>`.',
      '- **Merchant API**: `/api/v2/...`. Send the merchant\'s API token in the `token` header. A merchant only sees its own blocks and devices.',
      '',
      'In this page, click **Authorize**, paste the token(s), then use **Try it out** on any endpoint.',
      '',
      '## Responses',
      'Every response is JSON shaped like `{ "success": true|false, "message": "...", "data": ... }`. Lists that support paging also return `pagination`.',
      '',
      '## Meter commands',
      'Turn on/off and enable/disable only **queue** a command for the meter. Check the result with `GET /api/v2/admin/device/detail` → `command_status`.',
      '',
      'Some admin endpoints marked "No authentication is required" are currently open; treat them as internal.',
    ].join('\n'),
  },
  servers: [
    { url: '/', description: 'This server' },
    { url: 'https://iot2.owattspay.net', description: 'Production (domain)' },
    { url: 'http://66.29.130.36:5016', description: 'Production (direct IP)' },
  ],
  tags: tagNames.map(name => ({ name })),
  paths,
  components,
};
