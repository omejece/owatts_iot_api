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
var uuid = require('uuid');
const Op = Sequelize.Op;
const sequelize = require('../../models').sequelize;

const MAX_BULK_DELETE = 500;

// { blockId: number of devices } for the given block ids, in one query.
async function deviceCountsFor(blockIds){
    const ids = [...new Set(blockIds.filter(id => id != null))];
    if(!ids.length){ return {}; }
    const rows = await Device.findAll({
        attributes: ['block_id', [Sequelize.fn('COUNT', Sequelize.col('id')), 'device_count']],
        where: { block_id: { [Op.in]: ids } },
        group: ['block_id'],
        raw: true
    });
    const counts = {};
    rows.forEach(r => { counts[r.block_id] = Number(r.device_count) || 0; });
    return counts;
}

// Turn block rows into plain objects with device_count added.
async function withDeviceCounts(blocks){
    const list = (blocks || []).map(b => (b && typeof b.toJSON === 'function') ? b.toJSON() : b);
    const counts = await deviceCountsFor(list.map(b => b.id));
    return list.map(b => ({ ...b, device_count: counts[b.id] || 0 }));
}

// Accepts [1,2], "1,2" or ["1","2"]; returns unique positive integers, or null if any id is invalid.
function parseBlockIds(input){
    const raw = Array.isArray(input) ? input : (typeof input === 'string' ? input.split(',') : []);
    const ids = [];
    for(const v of raw){
        const n = Number(String(v).trim());
        if(!Number.isInteger(n) || n <= 0){ return null; }
        if(!ids.includes(n)){ ids.push(n); }
    }
    return ids;
}



module.exports =  {
    

     create: (req,res,next)=>{
        let myReq;
        myReq = req.body;
        
        Block.create({
            merchant_id: myReq.merchant,
            name: myReq.name,
            reference: uuid.v4(),
            address: myReq.address,
            capacity: myReq.capacity,
            latitude: myReq.latitude,
            longitude: myReq.longitude,
            data: {}
          }).then(block=>{
             console.log(block);
             res.setHeader('Content-type','application/json');
             res.status(200).json({
                 success:true,
                 message:"Block successfully added",
                 data:block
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
     },



     update: (req,res,next)=>{
          let myReq;
          myReq = req.body;

          Block.findOne({
            where:{
              reference: myReq.reference,
              merchant_id: myReq.merchant
            }
          }).then(myBlock=>{
             if(myBlock){
                 Block.update(
                  {
                    merchant_id: myReq.merchant,
                    name: myReq.name,
                    address: myReq.address,
                    capacity: myReq.capacity,
                    latitude: myReq.latitude,
                    longitude: myReq.longitude,
                    data: myBlock.data
                  },
                  {
                   where:{
                     reference: myReq.reference
                   }
                  }
                 ).then(block=>{
                    res.setHeader('Content-type','application/json');
                    res.status(200).send(JSON.stringify({
                        success:true,
                        message:"Block successfully updated",
                        data:[]
                    }));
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
                    message:"Invalid block",
                    data:[]
                }));
             }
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



     delete: (req,res,next)=>{
          let myReq;
          myReq = req.body;
          Block.findOne({
            where:{
              reference: myReq.reference
            }
          }).then(myBlock=>{
             if(myBlock){
                 Block.destroy(
                  {
                   where:{
                     reference: myReq.reference
                   }
                  }
                 ).then(block=>{
                    res.setHeader('Content-type','application/json');
                    res.status(200).send(JSON.stringify({
                        success:true,
                        message:"Block successfully removed",
                        data:[]
                    }));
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
                    message:"Invalid block",
                    data:[]
                }));
             }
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



     // DELETE or POST /block/bulk_delete   body: { "ids": [1, 2, 3] }
     // Deletes the blocks that have no devices. Blocks that still have devices are
     // skipped and reported, so devices are never left pointing at a deleted block.
     bulkDelete: async (req,res,next)=>{
          const send = (code, body) => { res.setHeader('Content-type','application/json'); res.status(code).send(JSON.stringify(body)); };
          const ids = parseBlockIds(req.body && req.body.ids);
          if(ids === null || !ids.length){
              return send(400, { success:false, message:'ids must be a non-empty list of block ids', data:{} });
          }
          if(ids.length > MAX_BULK_DELETE){
              return send(400, { success:false, message:'You can delete at most ' + MAX_BULK_DELETE + ' blocks at once', data:{} });
          }
          try{
              const result = await sequelize.transaction(async (t) => {
                  const blocks = await Block.findAll({ where: { id: { [Op.in]: ids } }, attributes: ['id', 'name', 'reference'], raw: true, transaction: t });
                  const found = new Set(blocks.map(b => b.id));
                  const counts = await deviceCountsFor(blocks.map(b => b.id));
                  const skipped = blocks.filter(b => counts[b.id] > 0).map(b => ({ id: b.id, name: b.name, reference: b.reference, device_count: counts[b.id] }));
                  const toDelete = blocks.filter(b => !counts[b.id]).map(b => b.id);
                  if(toDelete.length){
                      await Block.destroy({ where: { id: { [Op.in]: toDelete } }, transaction: t });
                  }
                  return { deleted: toDelete, skipped: skipped, not_found: ids.filter(id => !found.has(id)) };
              });
              const message = result.deleted.length + ' block(s) deleted'
                  + (result.skipped.length ? ', ' + result.skipped.length + ' skipped because they still have devices' : '')
                  + (result.not_found.length ? ', ' + result.not_found.length + ' not found' : '');
              return send(200, { success:true, message: message, data: result });
          }
          catch(err){
              console.log(err);
              return send(400, { success:false, message:'Could not delete blocks', data:{} });
          }
     },


     detail: (req,res,next)=>{
          let myReq;
          myReq = req.query;

          Block.findOne({
            where:{
              reference: myReq.reference
            },
            raw: true
          }).then(myBlock=>{
             if(myBlock){
                  Merchant.findOne({
                     where:{
                        id: myBlock.merchant_id 
                     }
                  }).then(async merchant=>{
                        myBlock.data = JSON.parse(myBlock.data);
                        myBlock.merchant = merchant;
                        myBlock.device_count = (await deviceCountsFor([myBlock.id]))[myBlock.id] || 0;
                        res.setHeader('Content-type','application/json');
                        res.status(200).send(JSON.stringify({
                            success:true,
                            message:"successfull",
                            data:myBlock
                        }));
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
                    message:"Invalid block",
                    data:[]
                }));
             }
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




     read: (req,res,next)=>{
           let myReq;
           myReq = req.query;
           let options;
           if(myReq.merchant_id){
              options = {
                    where:{
                       merchant_id: myReq.merchant_id
                    }
                }
           }

            Block.findAll(options).then(withDeviceCounts).then(myBlock=>{
                res.setHeader('Content-type','application/json');
                res.status(200).send(JSON.stringify({
                    success:true,
                    message:"successfull",
                    data:myBlock
                }));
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



     search: (req,res,next)=>{
          let myReq;
          myReq = req.query;

          Block.findAll({
            where:{
              reference: {
               [Op.like]: '%'+myReq.reference+'%'
              },
              merchant_id: myReq.merchant
            }
          }).then(withDeviceCounts).then(myBlock=>{
              res.setHeader('Content-type','application/json');
              res.status(200).send(JSON.stringify({
                  success:true,
                  message:"successfull",
                  data:myBlock
              }));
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


     blockDevices: (req,res,next)=>{
        let myReq;
        myReq = req.query;

        Block.findOne({
          where:{
            reference: myReq.reference
          },
          raw: true
        }).then(myBlock=>{
           if(myBlock){

                Device.findAll({
                    where:{
                        block_id: myBlock.id
                    }
                }).then(myDevices=>{

                    res.setHeader('Content-type','application/json');
                    res.status(200).send(JSON.stringify({
                        success:true,
                        message:"successfull",
                        data:myDevices
                    }));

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
                  message:"Invalid block",
                  data:[]
              }));
           }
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
 

}