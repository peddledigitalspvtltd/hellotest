const { withPostgresConnectionRetry: withDatabaseConnectionRetry } = require('@hellotest/platform/backend/src/utils/postgresConnectionRetry');

module.exports = { withDatabaseConnectionRetry };
