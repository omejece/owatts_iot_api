'use strict';
const {
  Model
} = require('sequelize');
module.exports = (sequelize, DataTypes) => {
  class devicelist extends Model {
    /**
     * Helper method for defining associations.
     * This method is not a part of Sequelize lifecycle.
     * The `models/index` file will call this method automatically.
     */
    static associate(models) {
      // define association here
    }
  };
  devicelist.init({
    imei: DataTypes.STRING,
    merchant_id: DataTypes.INTEGER,
    device_type: DataTypes.INTEGER,
    meter_type: DataTypes.INTEGER,
    status: DataTypes.INTEGER,
    simcard_phone: DataTypes.STRING(32)   // copied into devices.data.simcard_phone
  }, {
    sequelize,
    modelName: 'devicelist',
  });
  return devicelist;
};