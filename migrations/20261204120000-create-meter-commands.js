'use strict';
/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.createTable('meter_commands', {
      id: {
        allowNull: false,
        autoIncrement: true,
        primaryKey: true,
        type: Sequelize.INTEGER
      },
      imei: {
        allowNull: false,
        type: Sequelize.STRING
      },
      command: {
        allowNull: false,
        type: Sequelize.STRING(32)      // 'relay' for now
      },
      payload: {
        type: Sequelize.TEXT            // JSON, e.g. {"state":0}  (0 = ON, 1 = OFF)
      },
      status: {
        allowNull: false,
        defaultValue: 'pending',
        type: Sequelize.STRING(16)      // pending | sent | acked | superseded | expired | failed
      },
      attempts: {
        allowNull: false,
        defaultValue: 0,
        type: Sequelize.INTEGER
      },
      source: {
        type: Sequelize.STRING(32)      // frontend | enable | disable | legacy | system
      },
      requested_by: {
        type: Sequelize.INTEGER         // merchant id
      },
      last_sent_at: {
        type: Sequelize.DATE
      },
      acked_at: {
        type: Sequelize.DATE
      },
      expires_at: {
        type: Sequelize.DATE
      },
      error: {
        type: Sequelize.STRING
      },
      createdAt: {
        allowNull: false,
        type: Sequelize.DATE
      },
      updatedAt: {
        allowNull: false,
        type: Sequelize.DATE
      }
    });
    await queryInterface.addIndex('meter_commands', ['imei', 'status']);
    await queryInterface.addIndex('meter_commands', ['status', 'last_sent_at']);
  },
  async down(queryInterface, Sequelize) {
    await queryInterface.dropTable('meter_commands');
  }
};
