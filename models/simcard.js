'use strict';
const { Model } = require('sequelize');

// A SIM card line: its phone number by ICCID (see migrations/20261224120000-create-simcards.js).
module.exports = (sequelize, DataTypes) => {
  class simcard extends Model {
    static associate(models) {}
  }
  simcard.init({
    iccid: DataTypes.STRING(22),
    phone: DataTypes.STRING(20),
    business_type: DataTypes.STRING(50),
    name: DataTypes.STRING(100),
    billing_account: DataTypes.STRING(50),
    status: DataTypes.STRING(30)
  }, {
    sequelize,
    modelName: 'simcard',
  });
  return simcard;
};
