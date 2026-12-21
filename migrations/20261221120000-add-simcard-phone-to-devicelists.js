'use strict';
/*
 * The phone number of the SIM card in a device, entered when the device is added to the
 * device list (before it is installed and has a row in `devices`). When the device row is
 * created, or if it already exists, the number is copied into devices.data.simcard_phone.
 */
/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.addColumn('devicelists', 'simcard_phone', {
      type: Sequelize.STRING(32),
      allowNull: true
    });
  },
  async down(queryInterface) {
    await queryInterface.removeColumn('devicelists', 'simcard_phone');
  }
};
