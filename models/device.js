'use strict';
const {
  Model
} = require('sequelize');
// A JSON column can be missing (a partial Device.update builds an instance without it) or hold
// text that isn't JSON; return it as it is instead of throwing.
function parseJsonColumn(raw) {
  if (raw == null || typeof raw !== 'string') return raw;
  try { return JSON.parse(raw); } catch (e) { return raw; }
}

module.exports = (sequelize, DataTypes) => {
  class device extends Model {
    /**
     * Helper method for defining associations.
     * This method is not a part of Sequelize lifecycle.
     * The `models/index` file will call this method automatically.
     */
    static associate(models) {
      device.belongsTo(models.block,{foreignKey:'block_id'});
      device.belongsTo(models.devicetype,{foreignKey:'device_type'});
    }
  };
  device.init({
    block_id: DataTypes.INTEGER,
    merchant_id: DataTypes.INTEGER,
    imei: DataTypes.STRING,
    device_type: DataTypes.INTEGER,
    device_link_imei: DataTypes.STRING,
    errorCorrectionFactor: DataTypes.DOUBLE,
   // output: : DataTypes.INTEGER,
    //state: : DataTypes.INTEGER,
    data: {
      type: DataTypes.STRING,
      get(value) {
         return parseJsonColumn(this.getDataValue('data'));
      },
      set(value) {
        this.setDataValue('data',JSON.stringify(value));
      }
    },
    settings: {
      type: DataTypes.STRING,
      get(value) {
         return parseJsonColumn(this.getDataValue('settings'));
      },
      set(value) {
          this.setDataValue('settings',JSON.stringify(value));
      }
    },
    flags: {
      type: DataTypes.STRING,
      get(value) {
         return parseJsonColumn(this.getDataValue('flags'));
      },
      set(value) {
          this.setDataValue('flags',JSON.stringify(value));
      }
    }
  }, {
    sequelize,
    modelName: 'device',
  });
  return device;
};