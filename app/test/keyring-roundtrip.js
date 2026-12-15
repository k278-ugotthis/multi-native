const path = require('node:path');
const { readBlob, writeBlob } = require('../lib/keyring.js');

async function main() {
  if (process.platform !== 'win32') {
    console.log('Skipping keyring-roundtrip test: not on win32 platform');
    process.exit(0);
  }
  if (process.env.DRY_RUN === '1') {
    console.log('Skipping keyring-roundtrip test: DRY_RUN=1 is active');
    process.exit(0);
  }

  const target = 'gemini:antigravity';
  const initial = await readBlob(target);
  if (!initial) {
    console.error('Target not found in Windows Credential Manager:', target);
    process.exit(1);
  }

  console.log(`Initial read: target=${target}, userName=${initial.userName}, blobLength=${initial.blobBytes.length}`);

  // Re-write exact same bytes
  await writeBlob(target, initial.userName, initial.blobBytes);

  // Read back
  const second = await readBlob(target);
  if (!second) {
    console.error('Failed to read back credential after write');
    process.exit(1);
  }

  const matchBytes = Buffer.compare(initial.blobBytes, second.blobBytes) === 0;
  const matchUser = initial.userName === second.userName;
  const match = matchBytes && matchUser;

  console.log(`Read back: target=${target}, userName=${second.userName}, blobLength=${second.blobBytes.length}`);
  console.log(`Byte equality: ${matchBytes}, User equality: ${matchUser}`);
  console.log(`ROUNDTRIP MATCH: ${match}`);

  if (!match) {
    process.exit(1);
  }
}

main().catch(err => {
  console.error('Keyring roundtrip test failed:', err);
  process.exit(1);
});
