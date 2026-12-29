'use strict';
/*
 * SIM card lines: the phone number of each SIM card, by its ICCID. Filled by uploading the
 * network's line list (Excel) at POST /api/v2/admin/simcard/upload.
 */
/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.createTable('simcards', {
      id: { allowNull: false, autoIncrement: true, primaryKey: true, type: Sequelize.INTEGER },
      iccid: { allowNull: false, type: Sequelize.STRING(22), unique: true },   // simNumber
      phone: { allowNull: false, type: Sequelize.STRING(20) },                // publicIdentifier, e.g. 09031260158
      business_type: { allowNull: true, type: Sequelize.STRING(50) },         // Postpaid / Prepaid
      name: { allowNull: true, type: Sequelize.STRING(100) },
      billing_account: { allowNull: true, type: Sequelize.STRING(50) },
      status: { allowNull: true, type: Sequelize.STRING(30) },                // active, ...
      createdAt: { allowNull: false, type: Sequelize.DATE },
      updatedAt: { allowNull: false, type: Sequelize.DATE }
    });
    await queryInterface.addIndex('simcards', ['phone']);
  },
  async down(queryInterface) {
    await queryInterface.dropTable('simcards');
  }
};
