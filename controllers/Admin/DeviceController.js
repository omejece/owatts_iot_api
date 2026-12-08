require('dotenv').config();
var Sequelize = require('sequelize');
var Block = require('../../models').block;
var Consumption = require('../../models').consumption;
var Device = require('../../models').device;
var DeviceAlarm = require('../../models').devicealarm;
var DeviceList = require('../../models').devicelist;
var DeviceSetting = require('../../models').devicesetting;
const Model = require('../../models');
var DeviceType = require('../../models').devicetype;
var Runtime = require('../../models').runtime;
var GenLog = require('../../models').genlog;

var Merchant = require('../../models').merchant;
var Admin = require('../../models').admin;
const jwt = require("jsonwebtoken");
var Auth = require('../../middleware/AuthMiddleWare');
var uuid = require('uuid');
const Op = Sequelize.Op;
const MeterQueue = require('../../myplugins/meterCommandQueue');
const SplitterControl = require('../../myplugins/splitterControl');
const Pagination = require('../../myplugins/pagination');
const MAX_MOVE_DEVICES = 500;

// "a, b,c" or ["a","b"] -> unique, trimmed, non-empty IMEIs
function parseImeiList(input){
    const list = Array.isArray(input) ? input : (typeof input === 'string' ? input.split(',') : []);
    return [...new Set(list.map(v => String(v).trim()).filter(Boolean))];
}

// Turn a prepaid meter on or off (admin). A disabled meter is locked: it must be
// enabled before it can be turned on or off. control: 0 = on, 1 = off.
function setMeterPower(req, res, turnOn){
    const imei = req.body && req.body.imei;
    const reply = (code, success, message, data) => {
        res.setHeader('Content-type','application/json');
        res.status(code).send({ success: success, message: message, data: data || {} });
    };
    if(!imei){ return reply(400, false, 'imei is required'); }

    Device.findOne({ where: { imei: imei } }).then(async myDevice=>{
        if(!myDevice){ return reply(404, false, 'Invalid imei number'); }
        if(!MeterQueue.isPrepaidMeter(myDevice)){ return reply(400, false, 'Only prepaid meters can be turned on or off here'); }

        const data = myDevice.data || {};
        if(data.disabled == 1){
            return reply(409, false, 'Meter is disabled. Enable it before turning it on or off.', { disabled: 1 });
        }

        await Device.update(
            {
                data: {...data, control: turnOn ? 0 : 1},
                flags: {...(myDevice.flags || {}), is_control: 1},
                settings: myDevice.settings
            },
            { where: { id: myDevice.id } }
        );
        const command = await queueMeterRelay(myDevice, turnOn ? MeterQueue.RELAY_ON : MeterQueue.RELAY_OFF, turnOn ? 'admin_on' : 'admin_off', myDevice.merchant_id);
        return reply(200, true, turnOn ? 'Meter turn-on queued' : 'Meter turn-off queued', {
            command: command ? MeterQueue.describeCommand(command) : null
        });
    }).catch(err=>{
        console.log(err);
        reply(400, false, 'Could not update the meter');
    });
}


// Filters shared by the admin device list and search: merchant_id, block_id, device_type.
function adminDeviceFilters(query){
    const where = {};
    if(query.merchant_id){ where.merchant_id = query.merchant_id; }
    if(query.block_id){ where.block_id = query.block_id; }
    if(query.device_type){ where.device_type = query.device_type; }
    return where;
}

// Today's date in Lagos time, "YYYY-MM-DD". iotbridge saves daily consumption under this date.
function lagosToday(){
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Lagos', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}

// kWh used today by this IMEI: sum of data.total_consumption over today's consumption rows
// (meters have one row a day; Kike cookers can have several). 0 if nothing yet, null if it could not be read.
async function consumptionTodayKwh(imei){
    try{
        const rows = await Consumption.findAll({ where: { imei: String(imei), date_taken: lagosToday() }, attributes: ['data'], raw: true });
        let total = 0;
        for(const row of rows){
            const data = typeof row.data === 'string' ? JSON.parse(row.data) : row.data;   // raw rows skip the model's JSON getter
            const kwh = Number(data && data.total_consumption);
            if(Number.isFinite(kwh)){ total += kwh; }
        }
        return Math.round(total * 1000) / 1000;
    }
    catch(err){
        console.log('could not read today\'s consumption for', imei, err && err.message ? err.message : err);
        return null;
    }
}

// Current power-source mix of a block, in percent, from its energy-source monitor (obidder).
// A block without a monitor has no percentages; iotbridge then counts all consumption as grid,
// so it is reported the same way here, with monitored: false.
function blockPowerMix(blockData){
    let d = blockData;
    if(typeof d === 'string'){ try{ d = JSON.parse(d); }catch(e){ d = {}; } }
    d = (d && typeof d === 'object') ? d : {};
    const keys = { grid: 'grid_perc_power', solar: 'solar_perc_power', generator: 'gen_perc_power', battery: 'battery_perc_power' };
    const valid = (v) => v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v));
    const monitored = Object.values(keys).some(k => valid(d[k]));
    const mix = {};
    Object.entries(keys).forEach(([name, key]) => {
        mix[name] = monitored ? (valid(d[key]) ? Number(d[key]) : 0) : (name === 'grid' ? 100 : 0);
    });
    mix.monitored = monitored;
    return mix;
}

function sendDevicePage(res, result){
    res.setHeader('Content-type','application/json');
    res.status(200).send(JSON.stringify({
        success:true,
        message:'successfull',
        data:result.rows,
        pagination:result.pagination
    }));
}

function sendDeviceListError(res, err){
    console.log(err);
    res.setHeader('Content-type','application/json');
    res.status(400).send(JSON.stringify({
        success:false,
        message:'Error reading devices',
        data:[]
    }));
}


// Kike cooking start time: one minute from now, as "YYYY-MM-DD HH:MM:SS".
// (The old code added 1 to the minute field, which gave ":60" at the top of the hour.)
function kikeStartTime(){
    const d = new Date(Date.now() + 60 * 1000);
    const p = n => String(n).padStart(2, "0");
    return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) + " " + p(d.getHours()) + ":" + p(d.getMinutes()) + ":" + p(d.getSeconds());
}


// Prepaid meters get the relay change through the iotbridge command queue.
// A queue failure is logged, not returned: the device flags still drive the
// meter server's fallback path.
function queueMeterRelay(device, state, source, requestedBy){
    if(!MeterQueue.isPrepaidMeter(device)){ return null; }
    return MeterQueue.queueRelay({ imei: device.imei, state: state, source: source, requestedBy: requestedBy })
        .catch(err=>{ console.log('could not queue meter command for', device.imei, err && err.message ? err.message : err); });
}

module.exports = {
   
     create: (req,res,next)=>{
        let myReq;
        myReq = req.body;

        DeviceList.findOne({
            where:{
                imei: myReq.imei
            }
         }).then(devList=>{
            if(devList){
                if(devList.status === 0){
                    
                    Block.findOne({
                        where:{
                            reference: myReq.block_reference
                        }
                    }).then(myBlock=>{
                        if(myBlock){
                            
                            if(devList.device_type == 1){

                                var data = {
                                    "software_version": "",
                                    "simcard_iccd": "",
                                    "frequency": "0",
                                    "meter_type": devList.meter_type,
                                    "total_powerfactor": "0",
                                    "powerfactora": "0",
                                    "powerfactorb": "0",
                                    "powerfactorc": "0",
                                    "voltagea": "0",
                                    "voltageb": "0",
                                    "voltagec": "0",
                                    "currenta": "0",
                                    "currentb": "0",
                                    "currentc": "0",
                                    "total_activepower": "0",
                                    "activepowera": "0",
                                    "activepowerb": "0",
                                    "activepowerc": "0",
                                    "totalreactivepower": "0",
                                    "reactivepowera": "0",
                                    "reactivepowerb": "0",
                                    "reactivepowerc": "0",
                                    "cummulative_total_energy": "0",
                                    "cummulative_top_energy": "0",
                                    "cummulative_peak_energy": "0",
                                    "cummulative_flat_energy": "0",
                                    "cummulative_bottom_energy": "0",
                                    "source": "1",
                                    "control": "1",
                                    "output": "0",
                                    "disabled": "0",
                                    "ip_address": myReq.ip_address,
                                    "port": myReq.port,
                                    "ssid": myReq.ssid,
                                    "password": myReq.password,
                                };
                                
                                
                                var settings = {};
                               
                                Device.create(
                                   {
                                    block_id: myBlock.id,
                                    imei: myReq.imei,
                                    device_type: devList.device_type,
                                    device_link_imei: myReq.device_link_imei,
                                    merchant_id: myReq.merchant,
                                    data: data,
                                    flags: {"is_control":"0","is_disabled": "0","is_setting": "0"},
                                    settings: settings,
                                  },
                                  {
                                     include:["devicetype"]
                                  }
                                ).then(myDevice=>{

                                     DeviceList.update(
                                      {
                                        status: 1
                                      },
                                      {
                                        where:{
                                            imei: myReq.imei
                                        }
                                      }
                                     ).then(()=>{
                                         res.setHeader('Content-type','application/json');
                                         res.status(200).send(JSON.stringify({
                                             success:true,
                                             message:'device successfully added',
                                             data:myDevice
                                         }));
                                     }).catch(err=>{
                                        console.log(err);
                                         res.setHeader('Content-type','application/json');
                                         res.status(400).send(JSON.stringify({
                                             success:false,
                                             message:'Invalid device',
                                             data:{}
                                         }));   
                                     })
                                        
                                }).catch(err=>{
                                    console.log(err);
                                     res.setHeader('Content-type','application/json');
                                     res.status(400).send(JSON.stringify({
                                         success:false,
                                         message:'Invalid device',
                                         data:{}
                                     }));   
                                });

                            }
                            else if(devList.device_type == 2){
                                
                                var data = {
                                  "tableno":"",
                                  "size":myReq.size,
                                  "battery":"0",
                                  "signal_strength":"0",
                                  "signal_noise_ratio":"0",
                                  "temperature":"0",
                                  "longitude": myReq.longitude,
                                  "latitude": myReq.latitude,
                                  "valve":0,
                                  "output":0,
                                  "control":0,
                                  "disabled":"0",
                                  "cummulative_flow":0,
                                  "total_purchase":0,
                                  "available_gas":0,
                                  "recharged_data":0
                                }
                                
                                Device.create({
                                    block_id: myBlock.id,
                                    imei: myReq.imei,
                                    device_type: devList.device_type,
                                    device_link_imei: myReq.device_link_imei,
                                    merchant_id: myReq.merchant,
                                    data: data,
                                    flags: {"is_control":"0","is_disabled": "0","is_setting": "0"},
                                    settings: {},
                                }).then(myDevice=>{

                                     DeviceList.update(
                                      {
                                        status: 1
                                      },
                                      {
                                        where:{
                                            imei: myReq.imei
                                        }
                                      }
                                     ).then(()=>{
                                         res.setHeader('Content-type','application/json');
                                         res.status(200).send(JSON.stringify({
                                             success:true,
                                             message:'device successfully added',
                                             data:{}
                                         }));
                                     }).catch(err=>{
                                         res.setHeader('Content-type','application/json');
                                         res.status(400).send(JSON.stringify({
                                             success:false,
                                             message:'Invalid device',
                                             data:{}
                                         }));   
                                     })
                                        
                                }).catch(err=>{
                                     res.setHeader('Content-type','application/json');
                                     res.status(400).send(JSON.stringify({
                                         success:false,
                                         message:'Invalid device',
                                         data:{}
                                     }));   
                                });

                            }
                            else if(devList.device_type == 3){

                                var data = {
                                    control:0,
                                    points:{
                                       point1:{output:0,voltage:0,current:0,activepower:0},
                                       point2:{output:0,voltage:0,current:0,activepower:0},
                                       point3:{output:0,voltage:0,current:0,activepower:0},
                                       point4:{output:0,voltage:0,current:0,activepower:0},
                                       point5:{output:0,voltage:0,current:0,activepower:0},
                                       point6:{output:0,voltage:0,current:0,activepower:0},
                                       point7:{output:0,voltage:0,current:0,activepower:0},
                                       point8:{output:0,voltage:0,current:0,activepower:0}
                                    }
                                };
                                
                                Device.create({
                                    block_id: myBlock.id,
                                    imei: myReq.imei,
                                    device_type: devList.device_type,
                                    device_link_imei: myReq.device_link_imei,
                                    merchant_id: myReq.merchant,
                                    data: data,
                                    flags: {"is_control":"0","is_disabled": "0","is_setting": "0"},
                                    settings: {}
                                }).then(myDevice=>{

                                     DeviceList.update(
                                      {
                                        status: 1
                                      },
                                      {
                                        where:{
                                            imei: myReq.imei
                                        }
                                      }
                                     ).then(()=>{
                                         res.setHeader('Content-type','application/json');
                                         res.status(200).send(JSON.stringify({
                                             success:true,
                                             message:'device successfully added',
                                             data:{}
                                         }));
                                     }).catch(err=>{
                                         res.setHeader('Content-type','application/json');
                                         res.status(400).send(JSON.stringify({
                                             success:false,
                                             message:'Invalid device',
                                             data:{}
                                         }));   
                                     })
                                        
                                }).catch(err=>{
                                     res.setHeader('Content-type','application/json');
                                     res.status(400).send(JSON.stringify({
                                         success:false,
                                         message:'Invalid device',
                                         data:{}
                                     }));   
                                });

                            }
                            else if(devList.device_type == 4){

                                var data = {
                                    "output":"0",
                                    "control":"0",
                                };

                                Device.create({
                                    block_id: myBlock.id,
                                    imei: myReq.imei,
                                    device_type: devList.device_type,
                                    device_link_imei: myReq.device_link_imei,
                                    merchant_id: myReq.merchant,
                                    data: data,
                                    flags: {"is_control":"0","is_disabled": "0","is_setting": "0"},
                                    settings: {},
                                }).then(myDevice=>{

                                     DeviceList.update(
                                      {
                                        status: 1
                                      },
                                      {
                                        where:{
                                            imei: myReq.imei
                                        }
                                      }
                                     ).then(()=>{
                                         res.setHeader('Content-type','application/json');
                                         res.status(200).send(JSON.stringify({
                                             success:true,
                                             message:'device successfully added',
                                             data:{}
                                         }));
                                     }).catch(err=>{
                                         res.setHeader('Content-type','application/json');
                                         res.status(400).send(JSON.stringify({
                                             success:false,
                                             message:'Invalid device',
                                             data:{}
                                         }));   
                                     })
                                        
                                }).catch(err=>{
                                     res.setHeader('Content-type','application/json');
                                     res.status(400).send(JSON.stringify({
                                         success:false,
                                         message:'Invalid device',
                                         data:{}
                                     }));   
                                });
                            }
                            else if(devList.device_type == 5){

                                var data = {
                                    "output": "0",
                                    "control": "0"
                                };

                                Device.create({
                                    block_id: myBlock.id,
                                    imei: myReq.imei,
                                    device_type: devList.device_type,
                                    device_link_imei: myReq.device_link_imei,
                                    merchant_id: myReq.merchant,
                                    data: data,
                                    flags: {"is_control":"0","is_disabled": "0","is_setting": "0"},
                                    settings: {},
                                }).then(myDevice=>{

                                     DeviceList.update(
                                      {
                                        status: 1
                                      },
                                      {
                                        where:{
                                            imei: myReq.imei
                                        }
                                      }
                                     ).then(()=>{
                                         res.setHeader('Content-type','application/json');
                                         res.status(200).send(JSON.stringify({
                                             success:true,
                                             message:'device successfully added',
                                             data:{}
                                         }));
                                     }).catch(err=>{
                                         res.setHeader('Content-type','application/json');
                                         res.status(400).send(JSON.stringify({
                                             success:false,
                                             message:'Invalid device',
                                             data:{}
                                         }));   
                                     })
                                        
                                }).catch(err=>{
                                     res.setHeader('Content-type','application/json');
                                     res.status(400).send(JSON.stringify({
                                         success:false,
                                         message:'Invalid device',
                                         data:{}
                                     }));   
                                });

                            }
                            else if(devList.device_type == 6){

                                var data = {
                                    "number_of_slaves":myReq.number_of_slaves
                                };

                                Device.create({
                                    block_id: myBlock.id,
                                    imei: myReq.imei,
                                    device_type: devList.device_type,
                                    device_link_imei: myReq.device_link_imei,
                                    merchant_id: myReq.merchant,
                                    data: data,
                                    flags: {"is_control":"0","is_disabled": "0","is_setting": "0"},
                                    settings: {},
                                }).then(myDevice=>{

                                     DeviceList.update(
                                      {
                                        status: 1
                                      },
                                      {
                                        where:{
                                            imei: myReq.imei
                                        }
                                      }
                                     ).then(()=>{
                                         res.setHeader('Content-type','application/json');
                                         res.status(200).send({
                                             success:true,
                                             message:'device successfully added',
                                             data:{}
                                         });
                                     }).catch(err=>{
                                         res.setHeader('Content-type','application/json');
                                         res.status(400).send(JSON.stringify({
                                             success:false,
                                             message:'Invalid device',
                                             data:{}
                                         }));   
                                     })
                                        
                                }).catch(err=>{
                                     res.setHeader('Content-type','application/json');
                                     res.status(400).send(JSON.stringify({
                                         success:false,
                                         message:'Invalid device',
                                         data:{}
                                     }));   
                                });

                            }
                            else if(devList.device_type == 7){

                                var data = {
                                    "address": myReq.address,
                                    "state": "1",
                                    "vpv1": "0",
                                    "vpv2": "0",
                                    "vpv3": "0",
                                    "vbat": "0",
                                    "soc": "0",
                                    "soh": "0",
                                    "ppv1": "0",
                                    "ppv2": "0",
                                    "ppv3": "0",
                                    "pcharge": "0",
                                    "pdischarge": "0",
                                    "vacr": "0",
                                    "vacs": "0",
                                    "vact": "0",
                                    "fac": "0",
                                    "pinv": "0",
                                    "prec": "0",
                                    "linvrms": "0",
                                    "pf": "0",
                                    "vepsr": "0",
                                    "vepss": "0",
                                    "vepst": "0",
                                    "feps": "0",
                                    "peps": "0",
                                    "seps": "0",
                                    "ptogrid": "0",
                                    "ptouser": "0",
                                    "epv1_day": "0",
                                    "epv2_day": "0",
                                    "epv3_day": "0",
                                    "einv_day": "0",
                                    "erec_day": "0",
                                    "echg_day": "0",
                                    "edischg_day": "0",
                                    "eeps_day": "0",
                                    "etogrid_day": "0",
                                    "etouser_day": "0",
                                    "vbus1": "0",
                                    "vbus2": "0",
                                    "epv1_all": "0",
                                    "epv2_all": "0",
                                    "epv3_all": "0",
                                    "einv_all": "0",
                                    "erec_all": "0",
                                    "echg_all": "0",
                                    "edischg_all": "0",
                                    "eeps_all": "0",
                                    "etogrid_all": "0",
                                    "etouser_all": "0",
                                    "fault_code": "0",
                                    "warning_code": "0",
                                    "tinner": "0"
                                };

                                Device.create({
                                    block_id: myBlock.id,
                                    imei: myReq.imei,
                                    device_type: devList.device_type,
                                    device_link_imei: myReq.device_link_imei,
                                    merchant_id: myReq.merchant,
                                    data: data,
                                    flags: {"is_control":"0","is_disabled": "0","is_setting": "0"},
                                    settings: {},
                                }).then(myDevice=>{

                                     DeviceList.update(
                                      {
                                        status: 1
                                      },
                                      {
                                        where:{
                                            imei: myReq.imei
                                        }
                                      }
                                     ).then(()=>{
                                         res.setHeader('Content-type','application/json');
                                         res.status(200).send(JSON.stringify({
                                             success:true,
                                             message:'device successfully added',
                                             data:{}
                                         }));
                                     }).catch(err=>{
                                        console.log(err);
                                         res.setHeader('Content-type','application/json');
                                         res.status(400).send(JSON.stringify({
                                             success:false,
                                             message:'Invalid device',
                                             data:{}
                                         }));   
                                     })
                                        
                                }).catch(err=>{
                                    console.log(err);
                                     res.setHeader('Content-type','application/json');
                                     res.status(400).send(JSON.stringify({
                                         success:false,
                                         message:'Invalid device',
                                         data:{}
                                     }));   
                                });

                            }
                            

                        }
                        else{
                             res.setHeader('Content-type','application/json');
                             res.status(400).send(JSON.stringify({
                                 success:false,
                                 message:'Invalid block',
                                 data:{}
                             }));
                        }
                    }).catch(err=>{
                        console.log(err);
                        res.setHeader('Content-type','application/json');
                        res.status(400).send(JSON.stringify({
                            success:false,
                            message:'Error addind device 1',
                            data:err
                        }));
                    });

                }
                else{
                     res.setHeader('Content-type','application/json');
                     res.status(400).send(JSON.stringify({
                         success:false,
                         message:'Device already in use',
                         data:{}
                     }));
                }
            }
            else{
                 res.setHeader('Content-type','application/json');
                 res.status(400).send(JSON.stringify({
                     success:false,
                     message:'Invalid device',
                     data:{}
                 }));   
            }
         }).catch(err=>{
             console.log(err);
             res.setHeader('Content-type','application/json');
             res.status(400).send(JSON.stringify({
                 success:false,
                 message:'Error addind device 2',
                 data:{}
             }));
         })
         
     },




     update: (req,res,next)=>{
        let myReq;
        let mydata;
        myReq = req.body;

        DeviceList.findOne({
            where:{
                imei: myReq.imei
            }
         }).then(devList=>{
            if(devList){
                Block.findOne({
                    where:{
                        reference: myReq.block_reference
                    }
                }).then(myBlock=>{
                    if(myBlock){

                        Device.findOne({
                           where:{
                              imei: myReq.imei
                           }
                        }).then(myDevice=>{

                            if(myDevice) {

                                if(devList.device_type == 1){
                                    mydata = myDevice.data;
                                    mydata.ip_address = myReq.ip_address;
                                    mydata.ssid = myReq.ssid;
                                    mydata.password = myReq.password;
                                    mydata.meter_type = devList.meter_type;
                                    
                                    var setings = {};

                                    Device.update(
                                      {
                                        device_type: devList.device_type,
                                        device_link_imei: myReq.device_link_imei,
                                        block_id: myBlock.id,
                                        data: mydata,
                                        flags: myDevice.flags,
                                        settings: myDevice.settings
                                      },
                                      {
                                        where:{
                                           id: myDevice.id
                                        }
                                      }
                                    ).then(myDevice=>{
                                         res.setHeader('Content-type','application/json');
                                         res.status(200).send(JSON.stringify({
                                             success:true,
                                             message:'device successfully updated',
                                             data:{}
                                         }));   
                                    }).catch(err=>{
                                        console.log(err);
                                         res.setHeader('Content-type','application/json');
                                         res.status(400).send(JSON.stringify({
                                             success:false,
                                             message:'Could not update device',
                                             data:{}
                                         }));   
                                    })

                                }
                                else if(devList.device_type == 2){

                                    mydata = myDevice.data;
                                    mydata.size = myReq.size;
                                    mydata.longitude = myReq.longitude;
                                    mydata.latitude = myReq.latitude;

                                    Device.update(
                                      {
                                        device_type: devList.device_type,
                                        device_link_imei: myReq.device_link_imei,
                                        data: mydata,
                                        flags: myDevice.flags,
                                        block_id: myBlock.id,
                                        settings: myDevice.settings
                                      },
                                      {
                                        where:{
                                           id: myDevice.id
                                        }
                                      }
                                    ).then(myDevice=>{
                                         res.setHeader('Content-type','application/json');
                                         res.status(200).send(JSON.stringify({
                                             success:true,
                                             message:'device successfully updated',
                                             data:{}
                                         }));   
                                    }).catch(err=>{
                                         res.setHeader('Content-type','application/json');
                                         res.status(400).send(JSON.stringify({
                                             success:false,
                                             message:'Could not update device',
                                             data:{}
                                         }));   
                                    })
                                    
                                }
                                else if(devList.device_type == 3){

                                    Device.update(
                                      {
                                        device_type: devList.device_type,
                                        device_link_imei: myReq.device_link_imei,
                                        block_id: myBlock.id
                                      },
                                      {
                                        where:{
                                           id: myDevice.id
                                        }
                                      }
                                    ).then(myDevice=>{
                                         res.setHeader('Content-type','application/json');
                                         res.status(200).send(JSON.stringify({
                                             success:true,
                                             message:'device successfully updated',
                                             data:{}
                                         }));   
                                    }).catch(err=>{
                                         res.setHeader('Content-type','application/json');
                                         res.status(400).send(JSON.stringify({
                                             success:false,
                                             message:'Could not update device',
                                             data:{}
                                         }));   
                                    })
                                
                                }
                                else if(devList.device_type == 4){

                                    Device.update(
                                      {
                                        device_type: devList.device_type,
                                        block_id: myBlock.id,
                                        device_link_imei: myReq.device_link_imei
                                      },
                                      {
                                        where:{
                                           id: myDevice.id
                                        }
                                      }
                                    ).then(myDevice=>{
                                         res.setHeader('Content-type','application/json');
                                         res.status(200).send(JSON.stringify({
                                             success:true,
                                             message:'device successfully updated',
                                             data:{}
                                         }));   
                                    }).catch(err=>{
                                        console.log(err);
                                         res.setHeader('Content-type','application/json');
                                         res.status(400).send(JSON.stringify({
                                             success:false,
                                             message:'Could not update device',
                                             data:{}
                                         }));   
                                    })
                                    
                                }
                                else if(devList.device_type == 5){

                                    mydata = myDevice.data;
                                    mydata.cons_at_no_load = myReq.cons_at_no_load;
                                    mydata.fuel_cost_per_litre = myReq.fuel_cost_per_litre;
                                    mydata.fuel_cons_rate = myReq.fuel_cons_rate;
                                    mydata.capacity = myReq.capacity;

                                    Device.update(
                                      {
                                        device_type: devList.device_type,
                                        device_link_imei: myReq.device_link_imei,
                                        data: mydata,
                                        settings: myDevice.settings,
                                        block_id: myBlock.id,
                                        flags: myDevice.flags
                                      },
                                      {
                                        where:{
                                           id: myDevice.id
                                        }
                                      }
                                    ).then(myDevice=>{
                                         res.setHeader('Content-type','application/json');
                                         res.status(200).send(JSON.stringify({
                                                 success:true,
                                             message:'device successfully updated',
                                             data:{}
                                         }));   
                                    }).catch(err=>{
                                         console.log(err);
                                         res.setHeader('Content-type','application/json');
                                         res.status(400).send(JSON.stringify({
                                             success:false,
                                             message:'Could not update device',
                                             data:{}
                                         }));   
                                    })
                                    
                                }
                                else if(devList.device_type == 6){

                                    mydata = myDevice.data;
                                    mydata.number_of_slaves = myReq.number_of_slaves;

                                    Device.update(
                                      {
                                        device_type: devList.device_type,
                                        device_link_imei: myReq.device_link_imei,
                                        data: mydata,
                                        block_id: myBlock.id,
                                        settings: myDevice.settings,
                                        flags: myDevice.flags
                                      },
                                      {
                                        where:{
                                           id: myDevice.id
                                        }
                                      }
                                    ).then(myDevice=>{
                                         res.setHeader('Content-type','application/json');
                                         res.status(200).send(JSON.stringify({
                                             success:true,
                                             message:'device successfully updated',
                                             data:{}
                                         }));   
                                    }).catch(err=>{
                                         res.setHeader('Content-type','application/json');
                                         res.status(400).send(JSON.stringify({
                                             success:false,
                                             message:'Could not update device',
                                             data:{}
                                         }));   
                                    })
                                    
                                }
                                else if(devList.device_type == 7){

                                    mydata = myDevice.data;
                                    mydata.address = myReq.address;

                                    Device.update(
                                      {
                                        device_type: devList.device_type,
                                        device_link_imei: myReq.device_link_imei,
                                        data: mydata,
                                        flags: myDevice.flags,
                                        block_id: myBlock.id,
                                        settings: myDevice.settings
                                      },
                                      {
                                        where:{
                                           id: myDevice.id
                                        }
                                      }
                                    ).then(myDevice=>{
                                         res.setHeader('Content-type','application/json');
                                         res.status(200).send(JSON.stringify({
                                             success:true,
                                             message:'device successfully updated',
                                             data:{}
                                         }));   
                                    }).catch(err=>{
                                         res.setHeader('Content-type','application/json');
                                         res.status(400).send(JSON.stringify({
                                             success:false,
                                             message:'Could not update device',
                                             data:{}
                                         }));   
                                    })
                                    
                                }
                                else{
                                    res.setHeader('Content-type','application/json');
                                    res.status(400).send(JSON.stringify({
                                        success:false,
                                        message:'Unsupported device type ' + devList.device_type,
                                        data:{}
                                    }));
                                }

                            }
                            else{
                                res.setHeader('Content-type','application/json');
                                res.status(400).send(JSON.stringify({
                                    success:false,
                                    message:'Device has not been added yet (no device with this imei)',
                                    data:{}
                                }));
                            }

                        }).catch(err=>{
                            console.log(err);
                            res.setHeader('Content-type','application/json');
                            res.status(400).send(JSON.stringify({
                                success:false,
                                message:'error',
                                data:{}
                            }));
                        });
                        
                    }
                    else{
                         res.setHeader('Content-type','application/json');
                         res.status(400).send(JSON.stringify({
                             success:false,
                             message:'Invalid block (no block with this block_reference)',
                             data:""
                         }));
                    }
                }).catch(err=>{
                    console.log(err);
                    res.setHeader('Content-type','application/json');
                    res.status(400).send(JSON.stringify({
                        success:false,
                        message:'Error addind device',
                        data:err
                    }));
                });
            }
            else{
                 res.setHeader('Content-type','application/json');
                 res.status(400).send(JSON.stringify({
                     success:false,
                     message:'IMEI is not in the device list',
                     data:{}
                 }));   
            }
         }).catch(err=>{
             console.log(err);
             res.setHeader('Content-type','application/json');
             res.status(400).send(JSON.stringify({
                 success:false,
                 message:'Error addind device',
                 data:err
             }));
         })
         
     },





     delete: (req,res,next)=>{
     	let myReq;
        myReq = req.body;

        Device.findOne({
            where:{
               imei: myReq.imei
            }
         }).then(myDevice=>{
             if(myDevice){
                 Device.destroy({
                    where:{
                       imei: myReq.imei
                    }
                 }).then(()=>{
                     res.setHeader('Content-type','application/json');
                     res.status(200).send(JSON.stringify({
                         success:true,
                         message:'successfull',
                         data:{}
                     }));
                 }).catch(err=>{
                     console.log(err);
                     res.setHeader('Content-type','application/json');
                     res.status(400).send(JSON.stringify({
                         success:false,
                         message:'Error addind device',
                         data:err
                     }));
                 })
             }
             else{
                 res.setHeader('Content-type','application/json');
                 res.status(400).send(JSON.stringify({
                     success:false,
                     message:'Invalid imei number',
                     data:{}
                 }));
             }
         }).catch(err=>{
             console.log(err);
             res.setHeader('Content-type','application/json');
             res.status(400).send(JSON.stringify({
                 success:false,
                 message:'Error addind device',
                 data:err
             }));
         })
         
     },



     // GET /device/read?merchant_id=&block_id=&device_type=&page=&limit=
     // Without page/limit every matching device is returned (old behaviour).
     read: (req,res,next)=>{
        const myReq = req.query;
        Pagination.findPage(Device, {
            where: adminDeviceFilters(myReq),
            order: [['id','ASC']]
        }, myReq)
        .then(result=>sendDevicePage(res, result))
        .catch(err=>sendDeviceListError(res, err));
     },



     refillGas:  (req,res,next)=>{
     	let myReq;
        myReq = req.body;

         Device.findOne({
            where:{
              imei: myReq.imei
            },
            raw: true
         }).then(myDevice=>{
              var deviceData = myDevice.data;
              deviceData.available_gas = deviceData.size;
              
              Device.update(
                  {
                    data: deviceData,
                    flags: myDevice.flags,
                    settings: myDevice.settings
                  },
                  {
                    where:{
                        imei: myDevice.imei
                    }
                  }
              ).then(()=>{
                  
                  res.setHeader('Content-type','application/json');
                  res.status(200).send(JSON.stringify({
                      success:true,
                      message:'successfull',
                      data:{}
                  }));
                  
              }).catch(err=>{
                  console.log(err);
                  res.setHeader('Content-type','application/json');
                  res.status(400).send(JSON.stringify({
                      success:false,
                      message:'Error addind device',
                      data:err
                  }));
              })
              
          }).catch(err=>{
              console.log(err);
              res.setHeader('Content-type','application/json');
              res.status(400).send(JSON.stringify({
                  success:false,
                  message:'Error addind device',
                  data:err
              }));
          })
         
     },


     // PUT /device/move_block
     // body: { "imeis": "imei1,imei2,imei3", "block_reference": "<target block>",
     //         "from_block_reference": "<optional: only move meters that are in this block>" }
     // (block_id / from_block_id can be used instead of the references.)
     // Moved meters also take the merchant that owns the target block.
     moveToBlock: async (req,res,next)=>{
        const send = (code, body) => { res.setHeader('Content-type','application/json'); res.status(code).send(JSON.stringify(body)); };
        const body = req.body || {};
        const imeis = parseImeiList(body.imeis != null ? body.imeis : body.imei);
        if(!imeis.length){ return send(400, { success:false, message:'imeis is required (comma-separated IMEIs)', data:{} }); }
        if(imeis.length > MAX_MOVE_DEVICES){ return send(400, { success:false, message:'You can move at most ' + MAX_MOVE_DEVICES + ' meters at once', data:{} }); }

        const findBlock = (reference, id) => {
            if(reference){ return Block.findOne({ where: { reference: String(reference).trim() }, raw: true }); }
            if(id){ return Block.findOne({ where: { id: id }, raw: true }); }
            return Promise.resolve(undefined);
        };

        try{
            const target = await findBlock(body.block_reference, body.block_id);
            if(target === undefined){ return send(400, { success:false, message:'block_reference (target block) is required', data:{} }); }
            if(!target){ return send(400, { success:false, message:'Target block not found', data:{} }); }

            let source = null;
            if(body.from_block_reference || body.from_block_id){
                source = await findBlock(body.from_block_reference, body.from_block_id);
                if(!source){ return send(400, { success:false, message:'Source block (from_block_reference) not found', data:{} }); }
            }

            const result = await Model.sequelize.transaction(async (t) => {
                const devices = await Device.findAll({
                    where: { imei: { [Op.in]: imeis } },
                    attributes: ['id', 'imei', 'block_id', 'merchant_id'],
                    raw: true, transaction: t
                });
                const byImei = new Map(devices.map(d => [d.imei, d]));
                const moved = [], skipped = [], notFound = [];
                for(const imei of imeis){
                    const d = byImei.get(imei);
                    if(!d){ notFound.push(imei); continue; }
                    if(d.block_id == target.id){ skipped.push({ imei, reason: 'already in the target block' }); continue; }
                    if(source && d.block_id != source.id){ skipped.push({ imei, reason: 'not in the source block' }); continue; }
                    moved.push(d);
                }
                if(moved.length){
                    // The meter goes to the target block and to the merchant that owns that block.
                    const changes = { block_id: target.id };
                    if(target.merchant_id != null){ changes.merchant_id = target.merchant_id; }
                    await Device.update(changes, { where: { id: { [Op.in]: moved.map(d => d.id) } }, transaction: t });
                }
                const toMerchant = target.merchant_id != null ? target.merchant_id : null;
                return {
                    moved: moved.map(d => ({
                        imei: d.imei,
                        from_block_id: d.block_id,
                        to_block_id: target.id,
                        from_merchant_id: d.merchant_id,
                        to_merchant_id: toMerchant != null ? toMerchant : d.merchant_id,
                        merchant_changed: toMerchant != null && d.merchant_id != toMerchant
                    })),
                    skipped: skipped,
                    not_found: notFound
                };
            });

            const message = result.moved.length + ' meter(s) moved to ' + (target.name || ('block ' + target.id))
                + (result.skipped.length ? ', ' + result.skipped.length + ' skipped' : '')
                + (result.not_found.length ? ', ' + result.not_found.length + ' not found' : '');
            return send(200, { success:true, message: message, data: { target_block: { id: target.id, name: target.name, reference: target.reference }, ...result } });
        }
        catch(err){
            console.log(err);
            return send(400, { success:false, message:'Could not move meters', data:{} });
        }
     },


     detail: (req,res,next)=>{
     	let myReq;
        myReq = req.query;

        if(myReq.imei.startsWith("250")){
            var myImei = myReq.imei.substring(0,(myReq.imei.length-2));
            var myPoint = myReq.imei.substring(myReq.imei.length-2,myReq.imei.length);
            Device.findOne({
                where:{
                   imei: myImei
                },
                raw: true,
                include:[{model:Block, as:'block'}]
             }).then(myDevice=>{
                 if(myDevice){

                     myDevice.data = JSON.parse(myDevice.data);
                     myDevice.flags = JSON.parse(myDevice.flags);
                     myDevice.settings = JSON.parse(myDevice.settings);
                     //myDevice.block.data = JSON.parse(myDevice.block.data);
                     
                     var output = 0;
                     var myCurrOutPut = (myDevice.data.output/1);
                     var point = (myPoint/1) - 1;
                     output = SplitterControl.isPointSet(myCurrOutPut, point) ? 1 : 0;


                     myDevice.data.output = output > 0 ? 0 : 1;

                     Device.findOne({
                        where:{
                            block_id: myDevice.block_id,
                            device_type: 7
                        },
                        raw: true
                     }).then(async (myInverter)=>{
                         if(myInverter){
                            myInverter.data = typeof myInverter.data == 'string' ? JSON.parse(myInverter.data) : myInverter.data;
                            myInverter.flags = typeof myInverter.flags == 'string' ? JSON.parse(myInverter.flags) : myInverter.flags;
                            myInverter.settings = typeof myInverter.settings == 'string' ? JSON.parse(myInverter.settings) : myInverter.settings;
                            myDevice.inverter = myInverter;
                         }
                         myDevice.consToday = await consumptionTodayKwh(myReq.imei);   // kWh, this terminal's IMEI
                         // raw without nest: the block's columns come back as flat "block.x" keys
                         myDevice.blockPowerMix = blockPowerMix(myDevice.block ? myDevice.block.data : myDevice['block.data']);
                         res.status(200).send({
                             success:true,
                             message:'successfull',
                             data:myDevice
                         });
                         
                     }).catch(err=>{
                            console.log(err);
                           res.setHeader('Content-type','application/json');
                           res.status(400).send({
                               success:false,
                               message:err,
                               data:[]
                           });
                     });
                     
                 }
                 else{
                     res.setHeader('Content-type','application/json');
                     res.status(400).send(JSON.stringify({
                         success:false,
                         message:'Invalid imei number',
                         data:{}
                     }));
                 }
             }).catch(err=>{
                 console.log(err);
                 res.setHeader('Content-type','application/json');
                 res.status(400).send({
                     success:false,
                     message:'Error viewing device device',
                     data:err
                 });
             })
        }
        else{

            Device.findOne({
                where:{
                   imei: myReq.imei
                },
                include:[{model:Block,'as':'block'}],
                raw:true,
                nest:true   // without this the block comes back as flat "block.x" keys and myDevice.block is undefined
             }).then(myDevice=>{
                 if(myDevice){
                     
                     myDevice.data = typeof myDevice.data == 'string' ? JSON.parse(myDevice.data) : myDevice.data;
                     myDevice.flags = typeof myDevice.flags == 'string' ? JSON.parse(myDevice.flags) : myDevice.flags;
                     myDevice.settings = typeof myDevice.settings == 'string' ? JSON.parse(myDevice.settings) : myDevice.settings;
                     myDevice.block.data = typeof myDevice.block.data == 'string' ? JSON.parse(myDevice.block.data) : myDevice.block.data;
    
                     Device.findOne({
                        where:{
                            block_id: myDevice.block_id,
                            device_type: 7
                        },
                        raw: true
                     }).then(async (myInverter)=>{
                         if(myInverter){
                            myInverter.data = typeof myInverter.data == 'string' ? JSON.parse(myInverter.data) : myInverter.data;
                            myInverter.flags = typeof myInverter.flags == 'string' ? JSON.parse(myInverter.flags) : myInverter.flags;
                            myInverter.settings = typeof myInverter.settings == 'string' ? JSON.parse(myInverter.settings) : myInverter.settings;
                            myDevice.inverter = myInverter;
                         }
                         // prepaid meters: status of the latest relay commands (meter_commands)
                         if(MeterQueue.isPrepaidMeter(myDevice)){
                             myDevice.command_status = await MeterQueue.commandStatus(myDevice.imei).catch(err=>{
                                 console.log('could not read meter commands for', myDevice.imei, err && err.message ? err.message : err);
                                 return null;
                             });
                         }
                         myDevice.consToday = await consumptionTodayKwh(myDevice.imei);   // kWh used today (Lagos date)
                         myDevice.blockPowerMix = blockPowerMix(myDevice.block && myDevice.block.data);   // grid/solar/generator % now
                         res.status(200).send({
                             success:true,
                             message:'successfull',
                             data:myDevice
                         });
                         
                     }).catch(err=>{
                            console.log(err);
                           res.setHeader('Content-type','application/json');
                           res.status(400).send({
                               success:false,
                               message:err,
                               data:[]
                           });
                     });
                     
                 }
                 else{
                     res.setHeader('Content-type','application/json');
                     res.status(400).send(JSON.stringify({
                         success:false,
                         message:'Invalid imei number',
                         data:{}
                     }));
                 }
             }).catch(err=>{
                 console.log(err);
                 res.setHeader('Content-type','application/json');
                 res.status(400).send({
                     success:false,
                     message:'Error viewing device device',
                     data:err
                 });
             })

        } 
     },



     // GET /device/search?q=&imei=&merchant_id=&block_id=&device_type=&page=&limit=
     // q (or imei) matches part of the IMEI. Without page/limit every match is returned.
     search: (req,res,next)=>{
        const myReq = req.query;
        const where = adminDeviceFilters(myReq);
        const term = (myReq.q != null ? myReq.q : myReq.imei);
        if(term != null && String(term).trim() !== ''){
            where.imei = { [Op.like]: Pagination.likeTerm(String(term).trim()) };
        }
        Pagination.findPage(Device, {
            where: where,
            order: [['id','ASC']]
        }, myReq)
        .then(result=>sendDevicePage(res, result))
        .catch(err=>sendDeviceListError(res, err));
     },


     buyUnit: (req,res,next)=>{
        let myReq;
        myReq = req.body;

        Auth.Merchant(req.headers.token).then(myMerchant=>{
             Device.findOne({
                where:{
                   imei: myReq.imei
                }
             }).then(myDevice=>{
                 if(myDevice){
                     if(myDevice.device_type == 1 ){

                         var myDeviceData = myDevice.data;
                         myDeviceData.available_unit = (myDeviceData.available_unit/1) + (myReq.recharged_unit/1);
                         
                         Device.findOne(
                           {
                            data: myDeviceData,
                            flags: myDevice.flags,
                            settings: myDevice.settings
                           },
                           {
                            where:{
                               imei: myReq.imei
                            }
                           }
                         ).then(()=>{

                             res.setHeader('Content-type','application/json');
                             res.status(200).send({
                                 success:true,
                                 message:'successfully recharged',
                                 data:{available_unit:myDeviceData,recharged_unit:myReq.recharged_unit}
                             });

                         }).catch(err=>{
                           console.log(err);
                           res.setHeader('Content-type','application/json');
                           res.status(400).send(JSON.stringify({
                               success:false,
                               message:err,
                               data:[]
                           }));
                         });

                         

                     }
                     else if(myDevice.device_type == 2){
                             var myDeviceData = myDevice.data;
                             var myDeviceFlags = myDevice.flags;
                             var newData = {...myDeviceData,recharged_data:(myReq.recharged_unit/1)};
                             var newFlag = {...myDeviceFlags,is_recharged: 1};
                             
                             Device.update(
                               {
                                data: newData,
                                flags: newFlag,
                                settings: myDevice.settings
                               },
                               {
                                where:{
                                   imei: myReq.imei
                                }
                               }
                             ).then(()=>{
    
                                 res.setHeader('Content-type','application/json');
                                 res.status(200).send({
                                     success:true,
                                     message:'successfully recharged',
                                     data:{available_unit:myDeviceData,recharged_unit:myReq.recharged_unit}
                                 });
    
                             }).catch(err=>{
                               console.log(err);
                               res.setHeader('Content-type','application/json');
                               res.status(400).send(JSON.stringify({
                                   success:false,
                                   message:err,
                                   data:[]
                               }));
                             });
                     }
                     else{
                        res.setHeader('Content-type','application/json');
                         res.status(400).send(JSON.stringify({
                             success:false,
                             message:"you can't buy unut for this device its not a prepaid meter of kike",
                             data:{}
                         }));
                     }
                     
                 }
                 else{
                     res.setHeader('Content-type','application/json');
                     res.status(400).send(JSON.stringify({
                         success:false,
                         message:'Invalid imei number',
                         data:{}
                     }));
                 }
             }).catch(err=>{
                 console.log(err);
                 res.setHeader('Content-type','application/json');
                 res.status(400).send(JSON.stringify({
                     success:false,
                     message:'Error viewing device device',
                     data:err
                 }));
             })
        }).catch(err=>{
           console.log(err);
           res.setHeader('Content-type','application/json');
           res.status(400).send(JSON.stringify({
               success:false,
               message:err,
               data:[]
           }));
        });
         
      },
      


      generatorRuntime: (req,res,next)=>{
        let myReq;
        myReq = req.query;

        Runtime.findAll({
            where:{
                date_taken: myReq.date_taken,
                imei: myReq.imei
            },
            raw: true
        }).then(runtime=>{
           res.setHeader('Content-type','application/json');
           res.status(200).send({
               success:true,
               message:'Successful',
               data:runtime
           });
        }).catch(err=>{
           console.log(err);
           res.setHeader('Content-type','application/json');
           res.status(400).send({
               success:false,
               message:err,
               data:[]
           });
        });
         
     },




     generatorRuntimes: (req,res,next)=>{
        let myReq;
        myReq = req.query;

        Runtime.findAll({
            where:{
                imei: myReq.imei,
                date_taken:{
                    [Op.between]:[myReq.date_from,myReq.date_to]
                }
            },
            raw: true
        }).then(runtime=>{
           res.setHeader('Content-type','application/json');
           res.status(200).send({
               success:true,
               message:'Successful',
               data:runtime
           });
        }).catch(err=>{
           console.log(err);
           res.setHeader('Content-type','application/json');
           res.status(400).send({
               success:false,
               message:err,
               data:[]
           });
        });
         
     },




     generatorLog: (req,res,next)=>{
        let myReq;
        myReq = req.query;

        GenLog.findAll({
            where:{
                date_taken: myReq.date_taken,
                imei: myReq.imei
            },
            order: [
                ['id', 'DESC']
            ],
            raw: true
        }).then(mylog=>{
           res.setHeader('Content-type','application/json');
           res.status(200).send({
               success:true,
               message:'Successful',
               data:mylog
           });
        }).catch(err=>{
           console.log(err);
           res.setHeader('Content-type','application/json');
           res.status(400).send({
               success:false,
               message:err,
               data:[]
           });
        });
         
     },




     generatorLogs: (req,res,next)=>{
        let myReq;
        myReq = req.query;

        GenLog.findAll({
            where:{
                imei: myReq.imei,
                date_taken:{
                    [Op.between]:[myReq.date_from,myReq.date_to]
                }
            },
            order: [
                ['id', 'DESC']
            ],
            raw: true
        }).then(mylog=>{
           res.setHeader('Content-type','application/json');
           res.status(200).send({
               success:true,
               message:'Successful',
               data:mylog
           });
        }).catch(err=>{
           console.log(err);
           res.setHeader('Content-type','application/json');
           res.status(400).send({
               success:false,
               message:err,
               data:[]
           });
        });
         
     },
     
     
     deviceTypeDetail: (req,res,next)=>{
         let myReq;
         myReq = req.query;

         DeviceType.findOne({
             where:{
                 id: myReq.device_type_no
             }
         }).then(myDeviceTpe=>{
             if(myDeviceTpe){
               res.setHeader('Content-type','application/json');
               res.status(200).send({
                   success:true,
                   message:'Successful',
                   data:myDeviceTpe
               });
             }
             else{
                 
                res.setHeader('Content-type','application/json');
                res.status(400).send({
                   success:false,
                   message:'invalid device number',
                   data:[]
                });
                 
             }
           
        }).catch(err=>{
           console.log(err);
           res.setHeader('Content-type','application/json');
           res.status(400).send({
               success:false,
               message:err,
               data:[]
           });
        });
         
     },
     
     
     
     allDeviceTypes: (req,res,next)=>{
         let myReq;
         myReq = req.query;

         DeviceType.findAll().then(myDeviceTpes=>{
           res.setHeader('Content-type','application/json');
           res.status(400).send({
               success:true,
               message:'Successful',
               data:myDeviceTpes
           });
        }).catch(err=>{
           console.log(err);
           res.setHeader('Content-type','application/json');
           res.status(400).send({
               success:false,
               message:err,
               data:[]
           });
        });
         
     },
     
     // PUT /device/turn_on   body: { imei }
     turnOnMeter: (req,res,next)=>{ setMeterPower(req, res, true); },

     // PUT /device/turn_off  body: { imei }
     turnOffMeter: (req,res,next)=>{ setMeterPower(req, res, false); },


     disableDevice: (req,res,next)=>{
        /* console.log("*****owatts request to off meter Admin*******");
         console.log("*****Ip Log Admin*******");
         console.log(req);
         const clientIP = req.ip || req.connection.remoteAddress;
         console.log(clientIP);
          res.setHeader('Content-type','application/json');
                     res.status(401).send({
                      success:false,
                      message:'Not authorized',
                      data:[]
                     });
                     return 0;*/
         let myReq;
         myReq = req.body;
         if(myReq.imei.startsWith("250")){
            var myImei = myReq.imei.substring(0,(myReq.imei.length-2));
            var myPoint = myReq.imei.substring(myReq.imei.length-2,myReq.imei.length);

            Device.findOne({
                where:{
                  imei: myImei
                }
             }).then(myDevice=>{
                 if(myDevice){
                     myDevice.settings.control = myDevice.settings.control ? myDevice.settings.control : 0;
                     var myCurrControl = (myDevice.settings.control/1);
                     var point = (myPoint/1) - 1;
                     var newControl = SplitterControl.setPoint(myCurrControl, point, false).toString();
                    Device.update(
                      {
                        data: myDevice.data,
                        flags: {...myDevice.flags,isControl: 1},
                        settings: {...myDevice.settings,control:newControl}
                      },
                      {
                        where:{
                           id: myDevice.id
                        }
                      }
                    ).then(()=>{
                       res.setHeader('Content-type','application/json');
                       res.status(200).send({
                           success:true,
                           message: 'Successfully  controlled',
                           data:[]
                       });
                    }).catch(err=>{
                        res.setHeader('Content-type','application/json');
                       res.status(400).send({
                           success:false,
                           message:err,
                           data:[]
                       });
                    });
                 }
                 else{
 
                     res.setHeader('Content-type','application/json');
                     res.status(401).send({
                       success:false,
                       message:'Not authorized',
                       data:[]
                     });
 
                 }
              }).catch(err=>{
                   console.log(err);
                   res.setHeader('Content-type','application/json');
                   res.status(400).send({
                       success:false,
                       message:err,
                       data:[]
                   });
              }); 

        }
        else{
         Device.findOne({
            where:{
              imei: myReq.imei
            },
            raw: true
         }).then(myDevice=>{
             if(myDevice){
                let myDeviceData = myDevice.data;
                let myDeviceFlags= myDevice.flags;
                if(typeof myDeviceData === 'string'){
                   myDeviceData = JSON.parse(myDevice.data);
                   myDeviceFlags = JSON.parse(myDevice.flags);
                }
                

                var newData = {...myDeviceData,control:1,disabled: 1};
                var newFlag = {...myDeviceFlags,is_disabled:1,disabled: 1};
                Device.update(
                  {
                    data: newData,
                    flags: newFlag,
                    settings: typeof myDevice.settings == 'string' ? JSON.parse(myDevice.settings) : myDevice.settings
                  },
                  {
                    where:{
                       id: myDevice.id
                    }
                  }
                ).then(()=>{
                   return queueMeterRelay(myDevice, MeterQueue.RELAY_OFF, 'disable', myDevice.merchant_id);
                }).then(()=>{
                   res.setHeader('Content-type','application/json');
                   res.status(200).send({
                       success:true,
                       message:'Successfully disabled',
                       data:[]
                   });
                }).catch(err=>{
                    res.setHeader('Content-type','application/json');
                   res.status(400).send({
                       success:false,
                       message:err,
                       data:[]
                   });
                });
             }
             else{
               res.setHeader('Content-type','application/json');
               res.status(401).send({
                   success:false,
                   message:'Not authorized',
                   data:[]
               });
             }
         }).catch(err=>{
               console.log(err);
               res.setHeader('Content-type','application/json');
               res.status(400).send({
                   success:false,
                   message:err,
                   data:[]
               });
         });
       }
     },




     enableDevice: (req,res,next)=>{
         let myReq;
         myReq = req.body;
         if(myReq.imei.startsWith("250")){
            var myImei = myReq.imei.substring(0,(myReq.imei.length-2));
            var myPoint = myReq.imei.substring(myReq.imei.length-2,myReq.imei.length);
            Device.findOne({
                where:{
                  imei: myImei
                }
             }).then(myDevice=>{
                 if(myDevice){
                     myDevice.settings.control = myDevice.settings.control ? myDevice.settings.control : 0;
                     var myCurrControl = (myDevice.settings.control/1);
                     var point = (myPoint/1) - 1;
                     var newControl = SplitterControl.setPoint(myCurrControl, point, true).toString();
                    Device.update(
                      {
                        data: myDevice.data,
                        flags: {...myDevice.flags,isControl: 1},
                        settings: {...myDevice.settings,control:newControl}
                      },
                      {
                        where:{
                           id: myDevice.id
                        }
                      }
                    ).then(()=>{
                       res.setHeader('Content-type','application/json');
                       res.status(200).send({
                           success:true,
                           message: 'Successfully controlled',
                           data:[]
                       });
                    }).catch(err=>{
                        res.setHeader('Content-type','application/json');
                       res.status(400).send({
                           success:false,
                           message:err,
                           data:[]
                       });
                    });
                 }
                 else{
 
                     res.setHeader('Content-type','application/json');
                     res.status(401).send({
                       success:false,
                       message:'Not authorized',
                       data:[]
                     });
 
                 }
              }).catch(err=>{
                   console.log(err);
                   res.setHeader('Content-type','application/json');
                   res.status(400).send({
                       success:false,
                       message:err,
                       data:[]
                   });
              });   
         }
         else{
            Device.findOne({
                where:{
                  imei: myReq.imei
                }
            }).then(myDevice=>{
                if(myDevice){
                    let myDeviceData = myDevice.data;
                    let myDeviceFlags= myDevice.flags;
                    if(typeof myDeviceData === 'string'){
                      myDeviceData = JSON.parse(myDevice.data);
                      myDeviceFlags = JSON.parse(myDevice.flags);
                    }

                    

                    var newData = {...myDeviceData,control:0,disabled:0};
                    var newFlag = {...myDeviceFlags,is_disabled:1,is_control:1};

                    Device.update(
                    {
                        data: newData,
                        flags: newFlag,
                        settings: typeof myDevice.settings == 'string' ? JSON.parse(myDevice.settings) : myDevice.settings
                    },
                    {
                        where:{
                        id: myDevice.id
                        }
                    }
                    ).then(()=>{
                        return queueMeterRelay(myDevice, MeterQueue.RELAY_ON, 'enable', myDevice.merchant_id);
                    }).then(()=>{
                    res.setHeader('Content-type','application/json');
                    res.status(200).send({
                        success:true,
                        message:'Successfully enabled',
                        data:[]
                    });
                    }).catch(err=>{
                        res.setHeader('Content-type','application/json');
                    res.status(400).send({
                        success:false,
                        message:err,
                        data:[]
                    });
                    });
                }
                else{
                res.setHeader('Content-type','application/json');
                res.status(401).send({
                    success:false,
                    message:'Not authorized',
                    data:[]
                });
                }
            }).catch(err=>{
                console.log(err);
                res.setHeader('Content-type','application/json');
                res.status(400).send({
                    success:false,
                    message:err,
                    data:[]
                });
            });
        }
     },


     acChargeControl: (req,res,next)=>{

         let myReq;
         myReq = req.body;
         Device.findOne({
            where:{
              imei: myReq.imei
            }
         }).then(myDevice=>{
             if(myDevice){
                
                var newFlags = {...myDevice.flags,is_func_enable: 1};
                var cParam = myDevice.settings.func_enable;
                if(myReq.mode == 1){
                    cParam |= (1 << 7);
                }
                else{
                    cParam &= ~(1 << 7);
                }


                var mySetting = {
                   eps_enable_mode: ((cParam & 0xFFFF) & (1 << 0)) > 0 ? 1 : 0,
                   over_frequency_derate_enable: ((cParam & 0xFFFF) & (1 << 1)) > 0 ? 1 : 0,
                   drms_enable: ((cParam & 0xFFFF) & (1 << 2)) > 0 ? 1 : 0,
                   lvrt_enable: ((cParam & 0xFFFF) & (1 << 3)) > 0 ? 1 : 0,
                   anti_island_enable: ((cParam & 0xFFFF) & (1 << 4)) > 0 ? 1 : 0,
                   neutral_detection_enable: ((cParam & 0xFFFF) & (1 << 5)) > 0 ? 1 : 0,
                   soft_start_enable: ((cParam & 0xFFFF) & (1 << 6)) > 0 ? 1 : 0,
                   ac_charge_enable: ((cParam & 0xFFFF) & (1 << 7)) > 0 ? 1 : 0,
                   seamless_switch_enable: ((cParam & 0xFFFF) & (1 << 8)) > 0 ? 1 : 0,
                   turn_off_onn: ((cParam & 0xFFFF) & (1 << 9)) > 0 ? 1 : 0,
                   force_discharge_enable: ((cParam & 0xFFFF) & (1 << 10)) > 0 ? 1 : 0,
                   force_charge_enable: ((cParam & 0xFFFF) & (1 << 11)) > 0 ? 1 : 0,
                   iso_enable: ((cParam & 0xFFFF) & (1 << 12)) > 0 ? 1 : 0,
                   gfci_enable: ((cParam & 0xFFFF) & (1 << 13)) > 0 ? 1 : 0,
                   dci_enable: ((cParam & 0xFFFF) & (1 << 14)) > 0 ? 1 : 0,
                   feed_in_grid_enable: ((cParam & 0xFFFF) & (1 << 15)) > 0 ? 1 : 0,
                };

                var newSettings = {...myDevice.settings,func_enable:cParam,...mySetting};

                Device.update(
                  {
                    data: myDevice.data,
                    flags: newFlags,
                    settings: newSettings
                  },
                  {
                    where:{
                       id: myDevice.id
                    }
                  }
                ).then(()=>{
                   res.setHeader('Content-type','application/json');
                   res.status(200).send({
                       success:true,
                       message: myReq.mode == 1 ? 'Successfully enabled' : 'Successfully disabled',
                       data:[]
                   });
                }).catch(err=>{
                    res.setHeader('Content-type','application/json');
                   res.status(400).send({
                       success:false,
                       message:err,
                       data:[]
                   });
                });
             }
             else{

                 res.setHeader('Content-type','application/json');
                 res.status(401).send({
                   success:false,
                   message:'Not authorized',
                   data:[]
                 });

             }
          }).catch(err=>{
               console.log(err);
               res.setHeader('Content-type','application/json');
               res.status(400).send({
                   success:false,
                   message:err,
                   data:[]
               });
          });

     },



     powerInverter: (req,res,next)=>{

         let myReq;
         myReq = req.body;
         Device.findOne({
            where:{
              imei: myReq.imei
            }
         }).then(myDevice=>{
             if(myDevice){
                
                var newFlags = {...myDevice.flags,is_func_enable: 1};
                var cParam = myDevice.settings.func_enable;
                if(myReq.mode == 1){
                    cParam |= (1 << 9);
                }
                else{
                    cParam &= ~(1 << 9);
                }

                var mySetting = {
                   eps_enable_mode: ((cParam & 0xFFFF) & (1 << 0)) > 0 ? 1 : 0,
                   over_frequency_derate_enable: ((cParam & 0xFFFF) & (1 << 1)) > 0 ? 1 : 0,
                   drms_enable: ((cParam & 0xFFFF) & (1 << 2)) > 0 ? 1 : 0,
                   lvrt_enable: ((cParam & 0xFFFF) & (1 << 3)) > 0 ? 1 : 0,
                   anti_island_enable: ((cParam & 0xFFFF) & (1 << 4)) > 0 ? 1 : 0,
                   neutral_detection_enable: ((cParam & 0xFFFF) & (1 << 5)) > 0 ? 1 : 0,
                   soft_start_enable: ((cParam & 0xFFFF) & (1 << 6)) > 0 ? 1 : 0,
                   ac_charge_enable: ((cParam & 0xFFFF) & (1 << 7)) > 0 ? 1 : 0,
                   seamless_switch_enable: ((cParam & 0xFFFF) & (1 << 8)) > 0 ? 1 : 0,
                   turn_off_onn: ((cParam & 0xFFFF) & (1 << 9)) > 0 ? 1 : 0,
                   force_discharge_enable: ((cParam & 0xFFFF) & (1 << 10)) > 0 ? 1 : 0,
                   force_charge_enable: ((cParam & 0xFFFF) & (1 << 11)) > 0 ? 1 : 0,
                   iso_enable: ((cParam & 0xFFFF) & (1 << 12)) > 0 ? 1 : 0,
                   gfci_enable: ((cParam & 0xFFFF) & (1 << 13)) > 0 ? 1 : 0,
                   dci_enable: ((cParam & 0xFFFF) & (1 << 14)) > 0 ? 1 : 0,
                   feed_in_grid_enable: ((cParam & 0xFFFF) & (1 << 15)) > 0 ? 1 : 0,
                };

                var newSettings = {...myDevice.settings,func_enable:cParam,...mySetting};
             
                Device.update(
                  {
                    data: myDevice.data,
                    flags: newFlags,
                    settings: newSettings
                  },
                  {
                    where:{
                       id: myDevice.id
                    }
                  }
                ).then(()=>{
                   res.setHeader('Content-type','application/json');
                   res.status(200).send({
                       success:true,
                       message: myReq.mode == 1 ? 'Successfully enabled' : 'Successfully disabled',
                       data:[]
                   });
                }).catch(err=>{
                    res.setHeader('Content-type','application/json');
                   res.status(400).send({
                       success:false,
                       message:err,
                       data:[]
                   });
                });
             }
             else{

                 res.setHeader('Content-type','application/json');
                 res.status(401).send({
                   success:false,
                   message:'Not authorized',
                   data:[]
                 });

             }
          }).catch(err=>{
               console.log(err);
               res.setHeader('Content-type','application/json');
               res.status(400).send({
                   success:false,
                   message:err,
                   data:[]
               });
          });

     },




     onnSplitterTerminal: (req,res,next)=>{
        let myReq;
        myReq = req.body;
        Device.findOne({
           where:{
             imei: myReq.imei
           }
        }).then(myDevice=>{
            if(myDevice){
                myDevice.settings.control = myDevice.settings.control ? myDevice.settings.control : 0;
                    var myCurrControl = (myDevice.settings.control/1);
                    var point = (myReq.point/1) - 1;
                    var newControl = SplitterControl.setPoint(myCurrControl, point, true).toString();
                Device.update(
                  {
                    data: myDevice.data,
                    flags: {...myDevice.flags,isControl: 1},
                    settings: {...myDevice.settings,control:newControl}
                  },
                  {
                    where:{
                       id: myDevice.id
                    }
                  }
                ).then(()=>{
                   res.setHeader('Content-type','application/json');
                   res.status(200).send({
                       success:true,
                       message: 'Successfully control',
                       data:[]
                   });
                }).catch(err=>{
                    res.setHeader('Content-type','application/json');
                   res.status(400).send({
                       success:false,
                       message:err,
                       data:[]
                   });
                });
            }
            else{

                 res.setHeader('Content-type','application/json');
                 res.status(401).send({
                   success:false,
                   message:'Not authorized',
                   data:[]
                 });

            }
        }).catch(err=>{
              console.log(err);
              res.setHeader('Content-type','application/json');
              res.status(400).send({
                  success:false,
                  message:err,
                  data:[]
              });
        });
    },


    offSplitterTerminal: (req,res,next)=>{
        let myReq;
        myReq = req.body;
        Device.findOne({
           where:{
             imei: myReq.imei
           }
        }).then(myDevice=>{
            if(myDevice){
               myDevice.settings.control = myDevice.settings.control ? myDevice.settings.control : 0;
               var myCurrControl = (myDevice.settings.control/1);
               var point = (myReq.point/1) - 1;
               var newControl = SplitterControl.setPoint(myCurrControl, point, false).toString();
               Device.update(
                 {
                   data: myDevice.data,
                   flags: {...myDevice.flags,isControl: 1},
                   settings: {...myDevice.settings,control:newControl}
                 },
                 {
                   where:{
                      id: myDevice.id
                   }
                 }
               ).then(()=>{
                  res.setHeader('Content-type','application/json');
                  res.status(200).send({
                      success:true,
                      message: 'Successfully control',
                      data:[]
                  });
               }).catch(err=>{
                   res.setHeader('Content-type','application/json');
                  res.status(400).send({
                      success:false,
                      message:err,
                      data:[]
                  });
               });
            }
            else{

                res.setHeader('Content-type','application/json');
                res.status(401).send({
                  success:false,
                  message:'Not authorized',
                  data:[]
                });

            }
        }).catch(err=>{
              console.log(err);
              res.setHeader('Content-type','application/json');
              res.status(400).send({
                  success:false,
                  message:err,
                  data:[]
              });
        });
    },




    onnAllSplitterTerminal: (req,res,next)=>{
        let myReq;
        myReq = req.body;
        Device.findOne({
           where:{
             imei: myReq.imei
           }
        }).then(myDevice=>{
            if(myDevice){
               Device.update(
                 {
                   data: myDevice.data,
                   flags: {...myDevice.flags,isControl: 1},
                   settings: {...myDevice.settings,control:0xffffffff}
                 },
                 {
                   where:{
                      id: myDevice.id
                   }
                 }
               ).then(()=>{
                  res.setHeader('Content-type','application/json');
                  res.status(200).send({
                      success:true,
                      message: 'Successfully control',
                      data:[]
                  });
               }).catch(err=>{
                   res.setHeader('Content-type','application/json');
                  res.status(400).send({
                      success:false,
                      message:err,
                      data:[]
                  });
               });
            }
            else{

                res.setHeader('Content-type','application/json');
                res.status(401).send({
                  success:false,
                  message:'Not authorized',
                  data:[]
                });

            }
        }).catch(err=>{
              console.log(err);
              res.setHeader('Content-type','application/json');
              res.status(400).send({
                  success:false,
                  message:err,
                  data:[]
              });
        });
    },



    offAllSplitterTerminal: (req,res,next)=>{
        let myReq;
        myReq = req.body;
        Device.findOne({
           where:{
             imei: myReq.imei
           }
        }).then(myDevice=>{
            if(myDevice){
               Device.update(
                 {
                   data: myDevice.data,
                   flags: {...myDevice.flags,isControl: 1},
                   settings: {...myDevice.settings,control:0x00000000}
                 },
                 {
                   where:{
                      id: myDevice.id
                   }
                 }
               ).then(()=>{
                  res.setHeader('Content-type','application/json');
                  res.status(200).send({
                      success:true,
                      message: 'Successfully control',
                      data:[]
                  });
               }).catch(err=>{
                   res.setHeader('Content-type','application/json');
                  res.status(400).send({
                      success:false,
                      message:err,
                      data:[]
                  });
               });
            }
            else{

                res.setHeader('Content-type','application/json');
                res.status(401).send({
                  success:false,
                  message:'Not authorized',
                  data:[]
                });

            }
        }).catch(err=>{
              console.log(err);
              res.setHeader('Content-type','application/json');
              res.status(400).send({
                  success:false,
                  message:err,
                  data:[]
              });
        });
    },


    setKikeCookingTime: (req,res,next)=>{
        let myReq;
        myReq = req.body;
        Device.findOne({
            where:{
                imei: myReq.imei,
                device_type: 2
            }
         }).then(myDevice=>{
             var cookingTime = ((myReq.cookTime/1) * 60);
             var isCookTime = 1;
             var cookedTime = 0;
             var startKookTime = kikeStartTime();
             Device.update(
                {
                  data: {...myDevice.data,cookedTime:cookedTime,startKookTime:startKookTime},
                  settings:{...myDevice.settings,cookingTime:cookingTime},
                  flags: {...myDevice.flags,isCookTime:isCookTime}
                },
                {
                  where:{
                    imei: myReq.imei
                  }
                }
             ).then(()=>{
                res.setHeader('Content-type','application/json');
                res.status(200).send({
                    success:true,
                    message: 'Successfully set',
                    data:[]
                });
             }).catch(err=>{
                console.log(err);
                res.setHeader('Content-type','application/json');
                res.status(400).send({
                    success:false,
                    message:err,
                    data:[]
                });
            });

         }).catch(err=>{
            console.log(err);
            res.setHeader('Content-type','application/json');
            res.status(400).send({
                success:false,
                message:" invalid device",
                data:[]
            });
        });
         
     },




     resetKike: (req,res,next)=>{
        let myReq;
        myReq = req.body;
        Device.findOne({
            where:{
                imei: myReq.imei,
                device_type: 2
            }
         }).then(myDevice=>{
             var is_reset = 1;
             Device.update(
                {
                  data: {...myDevice.data},
                  settings:{...myDevice.settings},
                  flags: {...myDevice.flags,is_reset:1}
                },
                {
                  where:{
                    imei: myReq.imei
                  }
                }
             ).then(()=>{
                res.setHeader('Content-type','application/json');
                res.status(200).send({
                    success:true,
                    message: 'Successfully reset',
                    data:[]
                });
             }).catch(err=>{
                console.log(err);
                res.setHeader('Content-type','application/json');
                res.status(400).send({
                    success:false,
                    message:err,
                    data:[]
                });
            });

         }).catch(err=>{
            console.log(err);
            res.setHeader('Content-type','application/json');
            res.status(400).send({
                success:false,
                message:" invalid device",
                data:[]
            });
        });
         
     },



     cancelKikeCookingTime: (req,res,next)=>{
        let myReq;
        myReq = req.body;

        Device.findOne({
            where:{
                imei: myReq.imei,
                device_type: 2
            }
         }).then(myDevice=>{
             var cookingTime = 0;
             var isCookTime = 0;
             var cookedTime = 0;
             Device.update(
                {
                  data: {...myDevice.data,cookedTime:cookedTime},
                  settings:{...myDevice.settings,cookingTime:cookingTime},
                  flags: {...myDevice.flags,isCookTime:isCookTime}
                },
                {
                  where:{
                    imei: myReq.imei
                  }
                }
             ).then(()=>{
                res.setHeader('Content-type','application/json');
                res.status(200).send({
                    success:true,
                    message: 'Successfully cancelled',
                    data:[]
                });
             }).catch(err=>{
                console.log(err);
                res.setHeader('Content-type','application/json');
                res.status(400).send({
                    success:false,
                    message:err,
                    data:[]
                });
            });

         }).catch(err=>{
            console.log(err);
            res.setHeader('Content-type','application/json');
            res.status(400).send({
                success:false,
                message:" invalid device",
                data:[]
            });
        });
         
     },


     saveKikeAiWebHookData: async (req,res,next)=>{
          try{
               const result = await Device.findOne({
                    where:{
                        imei: req.body?.imei
                    }
                });

                if(!result)
                    throw "device not found"

                var deviceData = {
                    report: req.body.report,
                    balance: req.body.balance,
                    quantity: req.body.quantity,
                    unit: req.body.unit,
                    recharged_at: req.body.recharged_at,
                }

                var deviceData = {...result?.data,...deviceData};
                await Device.update(
                    {
                        data: deviceData
                    },
                    {
                        where:{
                            imei: req.body?.imei
                        }
                    }
                );

                return res.status(200).send({
                    success:true,
                    message:"successfully saved",
                    data:[]
                });

          }
          catch(err){
              console.log(err);
              return res.status(400).send({
                    success:false,
                    message:err,
                    data:[]
              });
          }
     },


    setDynamicK: async (req,res,next)=>{
          try{
               const result = await Device.findOne({
                    where:{
                        imei: req.body?.imei
                    }
                });

                if(!result)
                    throw "device not found"

                var deviceData = {
                    dynamicK: req.body.dynamicK,
                }

                var deviceData = {...result?.data,...deviceData};
                await Device.update(
                    {
                        data: deviceData
                    },
                    {
                        where:{
                            imei: req.body?.imei
                        }
                    }
                );

                return res.status(200).send({
                    success:true,
                    message:"successfully saved",
                    data:[]
                });

          }
          catch(err){
              console.log(err);
              return res.status(400).send({
                    success:false,
                    message:err,
                    data:[]
              });
          }
     },


    getDeviceDataLogsByDataId: async (req,res)=>{
        try{
            const result = await Model.DeviceLog.findAll({where:{
                imei: req.params?.imei,
                session_id: req.params?.sessionId
            }});

            return res.status(200).send({
                success:true,
                message:"data read",
                data:result
            });
        }
        catch(err){
            console.log(err);
            return res.status(400).send({
                success:false,
                message:err,
                data:[]
            });           
        }
    },


    getDeviceDataLogs: async (req,res)=>{
        try{
        const result = await Model.DeviceLog.findAll({where:{
                imei: req.params?.imei
            }});

            return res.status(200).send({
                success:true,
                message:"data read",
                data:result
            });
        }
        catch(err){
            console.log(err);
            return res.status(400).send({
                success:false,
                message:err,
                data:[]
            });           
        }
    },








};

