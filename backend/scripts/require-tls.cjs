'use strict';
// Scope certificate verification to this command and its children, not the machine.
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '1';
