require('dotenv').config();
var Sequelize = require('sequelize');
var Block = require('../../models').block;
var Consumption = require('../../models').consumption;
var Device = require('../../models').device;
var DeviceAlarm = require('../../models').devicealarm;
var DeviceList = require('../../models').devicelist;
var DeviceSetting = require('../../models').devicesetting;
var Merchant = require('../../models').merchant;
var Admin = require('../../models').admin;
const jwt = require("jsonwebtoken");
var Auth = require('../../middleware/AuthMiddleWare');
var sequelize = require('../../models').sequelize;
const { normalizeSimcardPhone, setDeviceSimcardPhone } = require('../../myplugins/simcardPhone');
var uuid = require('uuid');
const Op = Sequelize.Op;


module.exports = {
   
     // Add a device to the device list. Optional simcard_phone: the phone number of its
     // SIM card. It is kept on the list entry and copied into devices.data.simcard_phone
     // when the device is created (or now, if a device with this IMEI already exists).
     create: async (req,res,next)=>{
         const myReq = req.body || {};
         const fail = (message, data) => res.status(400).json({ success:false, message, data: data || {} });
         try{
             if(!myReq.imei){ return fail('imei is required'); }
             const phone = normalizeSimcardPhone(myReq.simcard_phone);
             if(phone.error){ return fail(phone.error); }

             const devList = await DeviceList.findOne({ where:{ imei: myReq.imei } });
             if(devList){ return fail('device already exist'); }

             const myDevice = await DeviceList.create({
                 device_type: myReq.device_type,
                 status: 0,
                 meter_type: myReq.meter_type,
                 imei: myReq.imei,
                 simcard_phone: phone.phone || null
             });
             if(phone.phone){
                 await setDeviceSimcardPhone(sequelize, myReq.imei, phone.phone);
             }
             res.status(200).json({ success:true, message:'device successfully added', data:myDevice });
         }
         catch(err){
             console.log(err);
             fail('Error adding device', err && err.message);
         }
     },




     // Update a device list entry. simcard_phone: send a number to set it, "" or null to
     // clear it, or leave it out to keep it. It is also written to the device's data.
     update: async (req,res,next)=>{
         const myReq = req.body || {};
         const fail = (message, data) => res.status(400).json({ success:false, message, data: data || {} });
         try{
             const phone = normalizeSimcardPhone(myReq.simcard_phone);
             if(phone.error){ return fail(phone.error); }

             const devList = await DeviceList.findOne({ where:{ imei: myReq.imei } });
             if(!devList){ return fail('Invalid device'); }

             const changes = {
                 device_type: myReq.device_type != null ? myReq.device_type : devList.device_type,
                 status: myReq.status != null ? myReq.status : devList.status,
                 meter_type: myReq.meter_type != null ? myReq.meter_type : devList.meter_type
             };
             if(phone.phone !== undefined){ changes.simcard_phone = phone.phone; }

             await sequelize.transaction(async (t) => {
                 await DeviceList.update(changes, { where:{ imei: myReq.imei }, transaction: t });
                 if(phone.phone !== undefined){
                     await setDeviceSimcardPhone(sequelize, myReq.imei, phone.phone, t);
                 }
             });
             res.status(200).json({ success:true, message:'device successfully updated', data:{} });
         }
         catch(err){
             console.log(err);
             fail('Error updating device', err && err.message);
         }
     },




     delete: (req,res,next)=>{
     	 let myReq;
         myReq = req.query;
         DeviceList.findOne({
            where:{
               imei: myReq.imei
            }
         }).then(myDevice=>{
         	 if(myDevice){
         	 	 DeviceList.destroy({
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
         });
     },



     read: (req,res,next)=>{
     	 let myReq;
         myReq = req.query;
         DeviceList.findAll().then(myDevices=>{
             res.setHeader('Content-type','application/json');
             res.status(200).send(JSON.stringify({
                 success:true,
                 message:'successfull',
                 data:myDevices
             }));
         }).catch(err=>{
         	 console.log(err);
         	 res.setHeader('Content-type','application/json');
             res.status(400).send(JSON.stringify({
                 success:false,
                 message:'Error addind device',
                 data:err
             }));
         });
     },


     detail: (req,res,next)=>{
     	 let myReq;
         myReq = req.query;
         DeviceList.findOne({
            where:{
               imei: myReq.imei
            }
         }).then(myDevice=>{
         	 if(myDevice){
                 res.setHeader('Content-type','application/json');
	             res.status(200).send(JSON.stringify({
                     success:true,
	                 message:'successfull',
	                 data:myDevice
	             }));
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
         });
     },



     search: (req,res,next)=>{
         let myReq;
         myReq = req.query;
         DeviceList.findOne({
            where:{
             imei: {
              [Op.like]: '%'+myReq.imei+'%'
             }
            }
         }).then(myDevice=>{
             res.setHeader('Content-type','application/json');
             res.status(200).send(JSON.stringify({
                 success:true,
                 message:'successfull',
                 data:myDevice
             }));
         }).catch(err=>{
             console.log(err);
             res.setHeader('Content-type','application/json');
             res.status(400).send(JSON.stringify({
                 success:false,
                 message:'Error addind device',
                 data:err
             }));
         });
     },




};

