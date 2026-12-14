// CommonJS lets both the Node startup preload and the Next config use this reader.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const fs = require('node:fs');

/** @param {string | URL} envFile */
function readEnvPort(envFile) {
  let contents;
  try {
    contents = fs.readFileSync(envFile, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  }

  const assignments = contents.matchAll(
    /^[ \t]*(?:export[ \t]+)?PORT[ \t]*=[ \t]*(?:"([^"\r\n]*)"|'([^'\r\n]*)'|([^#\r\n]*))/gm,
  );
  let port;
  for (const [, doubleQuoted, singleQuoted, unquoted] of assignments) {
    port = (doubleQuoted ?? singleQuoted ?? unquoted).trim();
  }
  return port;
}

exports.readEnvPort = readEnvPort;
