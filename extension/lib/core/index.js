'use strict';

module.exports = {
  ...require('./paths'),
  ...require('./files'),
  ...require('./log'),
  ...require('./compile'),
  ...require('./templates'),
  ...require('./wsclient'),
  ...require('./zip'),
  OT: require('./ot'),
  VERSION: require('../../package.json').version,
};
