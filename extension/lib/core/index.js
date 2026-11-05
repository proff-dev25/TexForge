'use strict';

module.exports = {
  ...require('./paths'),
  ...require('./files'),
  ...require('./log'),
  ...require('./compile'),
  ...require('./templates'),
  VERSION: require('../../package.json').version,
};
