// The physical table name stays stable during rollout. Production reads and
// mutations use the composite key via EntrancePracticeService.
module.exports = {
  tableName: 'j_caver_entrance_explorer',

  attributes: {
    status: {
      type: 'string',
      isIn: ['goal', 'explored'],
      defaultsTo: 'explored',
    },

    caver: {
      columnName: 'id_caver',
      model: 'TCaver',
    },

    entrance: {
      columnName: 'id_entrance',
      model: 'TEntrance',
    },
  },
};
