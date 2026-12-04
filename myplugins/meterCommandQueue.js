/*
 * Queue relay commands for prepaid meters (device_type 1).
 *
 * The meter server in the iotbridge app no longer acts on flags alone: it sends
 * meters the commands in the meter_commands table (shared database), one at a
 * time, and marks each one acked when the meter replies. This mirrors
 * MeterCommandController.enqueueRelay in iotbridge, so keep the two in step.
 *
 * After queuing, the meter server is nudged with a front-end (0x6A) frame so a
 * connected meter gets the command at once. If the nudge cannot be delivered,
 * the command is still sent the next time the meter reports.
 */
var net = require('net');
var MeterCommand = require('../models').metercommand;

var PREPAID_METER_TYPE = 1;
var RELAY_ON = 0x00;
var RELAY_OFF = 0x01;
var DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;

var FRONTEND_SOI = 0x6a;
var FRONTEND_NUDGE = 0x85; // any front-end command means "check this meter's queue"
var EOD = 0x0d;

function isPrepaidMeter(device){
    return !!device && device.device_type == PREPAID_METER_TYPE;
}

// 0x6A | cmd | len | imei (ASCII) | cmd | checksum | 0x0D
function buildNudgeFrame(imei){
    var imeiBytes = Buffer.from(String(imei), 'ascii');
    var body = Buffer.concat([Buffer.from([FRONTEND_NUDGE, imeiBytes.length]), imeiBytes, Buffer.from([FRONTEND_NUDGE])]);
    var crc = 0;
    for(var i = 0; i < body.length; ++i){ crc += body[i]; }
    return Buffer.concat([Buffer.from([FRONTEND_SOI]), body, Buffer.from([crc & 0xff, EOD])]);
}

function nudgeMeterServer(imei){
    var host = process.env.PREPAID_METER_HOST || process.env.SERVER_IP;
    var port = process.env.PREPAID_METER_PORT;
    if(!host || !port){ return Promise.resolve(false); }

    return new Promise(function(resolve){
        var conn = net.createConnection({ host: host, port: Number(port) }, function(){
            conn.end(buildNudgeFrame(imei), function(){ resolve(true); });
        });
        conn.setTimeout(5000, function(){ conn.destroy(); resolve(false); });
        conn.on('error', function(err){
            console.log('prepaid meter server unreachable:', err.message);
            resolve(false);
        });
    });
}

// state: RELAY_ON (0) or RELAY_OFF (1). Older unsent relay commands are superseded,
// because the relay is a state, not an action.
async function queueRelay({ imei, state, source, requestedBy, ttlMs }){
    await MeterCommand.update(
        { status: 'superseded' },
        { where: { imei: imei, command: 'relay', status: 'pending' } }
    );
    var command = await MeterCommand.create({
        imei: imei,
        command: 'relay',
        payload: { state: Number(state) },
        status: 'pending',
        attempts: 0,
        source: source || 'api',
        requested_by: requestedBy || null,
        expires_at: new Date(Date.now() + (ttlMs || DEFAULT_TTL_MS)),
    });

    nudgeMeterServer(imei).catch(function(){});
    return command;
}

module.exports = {
    PREPAID_METER_TYPE: PREPAID_METER_TYPE,
    RELAY_ON: RELAY_ON,
    RELAY_OFF: RELAY_OFF,
    isPrepaidMeter: isPrepaidMeter,
    buildNudgeFrame: buildNudgeFrame,
    queueRelay: queueRelay,
};
