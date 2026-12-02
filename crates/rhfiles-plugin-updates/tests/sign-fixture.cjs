// Disposable publisher for integration tests. The private key exists only for
// this process; the production publisher and client never accept this identity.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const directory = process.argv[2];
const manifest = fs.readFileSync(path.join(directory, 'manifest.json'));
const {privateKey, publicKey} = crypto.generateKeyPairSync('ed25519');
const keyId = crypto.randomBytes(8);
const base64 = value => value.toString('base64');
const packet = (type, bytes) => base64(Buffer.concat([Buffer.from(type), keyId, bytes]));
const rawKey = publicKey.export({type:'spki', format:'der'}).subarray(-32);
const signature = crypto.sign(null, crypto.createHash('blake2b512').update(manifest).digest(), privateKey);
const comment = 'RHFiles integration fixture';
const globalSignature = crypto.sign(null, Buffer.concat([signature,Buffer.from(comment)]), privateKey);
const lines = ['untrusted comment: integration test',packet('ED',signature),'trusted comment: '+comment,base64(globalSignature),''];
fs.writeFileSync(path.join(directory,'qa.pub'),'untrusted comment: test key\n'+packet('Ed',rawKey)+'\n');
fs.writeFileSync(path.join(directory,'catalog.json'),JSON.stringify({
  manifest:base64(manifest),signature:base64(Buffer.from(lines.join('\n'))),
}));
