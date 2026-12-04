'use strict';
const { Model } = require('sequelize');

module.exports = (sequelize, DataTypes) => {
  class metercommand extends Model {}

  metercommand.init({
    imei: DataTypes.STRING,
    command: DataTypes.STRING,
    payload: {
      type: DataTypes.TEXT,
      get() {
        const raw = this.getDataValue('payload');
        try { return raw ? JSON.parse(raw) : {}; } catch (e) { return {}; }
      },
      set(value) {
        this.setDataValue('payload', JSON.stringify(value || {}));
      }
    },
    status: DataTypes.STRING,
    attempts: DataTypes.INTEGER,
    source: DataTypes.STRING,
    requested_by: DataTypes.INTEGER,
    last_sent_at: DataTypes.DATE,
    acked_at: DataTypes.DATE,
    expires_at: DataTypes.DATE,
    error: DataTypes.STRING,
  }, {
    sequelize,
    modelName: 'metercommand',
    tableName: 'meter_commands',
  });

  return metercommand;
};
