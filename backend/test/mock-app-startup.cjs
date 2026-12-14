'use strict';
// Offline startup smoke fixture: replaces the application before main imports it.
// Never constructs Nest, opens a DB or creates a listening socket.
const path = require.resolve('../src/create-app.ts');
require.cache[path] = {
  id: path, filename: path, loaded: true,
  exports: {
    createApp: async () => {
      if (process.env.TMS_STARTUP_SMOKE_DNS_ERROR === '1') {
        throw Object.assign(new Error('synthetic-private-details'), { code: 'ENOTFOUND', syscall: 'getaddrinfo' });
      }
      return { listen: async () => console.log('PASS: main reached the mocked listen method; no server or database was started.') };
    },
  },
};
