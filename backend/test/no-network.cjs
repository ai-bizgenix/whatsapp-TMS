'use strict';
// This preload is only for config/mock tests: no DB, listeners, DNS or providers.
const { syncBuiltinESMExports } = require('node:module');
const deny = () => { throw new Error('Network and external effects are disabled in setup unit tests.'); };
require('node:net').Socket.prototype.connect = deny;
require('node:net').Server.prototype.listen = deny;
require('node:dgram').createSocket = deny;
const dns = require('node:dns');
for (const key of Object.keys(dns)) {
  if (/^(lookup|resolve|reverse)/.test(key) && typeof dns[key] === 'function') dns[key] = deny;
}
for (const key of Object.keys(dns.promises)) {
  if (/^(lookup|resolve|reverse)/.test(key)) dns.promises[key] = async () => deny();
}
if (process.env.NODE_TEST_CONTEXT) {
  const child = require('node:child_process');
  for (const key of ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork']) child[key] = deny;
}
syncBuiltinESMExports();
