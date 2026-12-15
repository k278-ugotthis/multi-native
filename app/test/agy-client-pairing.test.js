const assert = require('node:assert/strict');
const { scanClientFromBuffer } = require('../lib/agyclient.js');

/**
 * Builds a minimal valid PE32+ (AMD64) binary containing .text and .rdata sections
 * so we can test RIP-relative LEA pairing deterministically without external fixtures.
 */
function buildSyntheticPe64({ textBytes, rdataBytes }) {
  const peOff = 0x80;
  const numSections = 2;
  const optSize = 0xf0;
  const headerEnd = peOff + 24 + optSize + numSections * 40;
  const textRawPtr = Math.ceil(headerEnd / 0x200) * 0x200;
  const textRawSize = Math.max(0x200, Math.ceil(textBytes.length / 0x200) * 0x200);
  const rdataRawPtr = textRawPtr + textRawSize;
  const rdataRawSize = Math.max(0x200, Math.ceil(rdataBytes.length / 0x200) * 0x200);

  const textVaddr = 0x1000;
  const rdataVaddr = 0x2000 + Math.ceil(textRawSize / 0x1000) * 0x1000;

  const buf = Buffer.alloc(rdataRawPtr + rdataRawSize);
  // DOS header
  buf.writeUInt16LE(0x5a4d, 0);
  buf.writeUInt32LE(peOff, 0x3c);
  // PE signature + COFF header
  buf.writeUInt32LE(0x00004550, peOff);
  buf.writeUInt16LE(0x8664, peOff + 4); // AMD64
  buf.writeUInt16LE(numSections, peOff + 6);
  buf.writeUInt16LE(optSize, peOff + 20);
  // Optional header magic PE32+
  buf.writeUInt16LE(0x020b, peOff + 24);

  const secOff = peOff + 24 + optSize;
  // .text section header
  buf.write('.text\0\0\0', secOff, 'ascii');
  buf.writeUInt32LE(textBytes.length, secOff + 8);
  buf.writeUInt32LE(textVaddr, secOff + 12);
  buf.writeUInt32LE(textRawSize, secOff + 16);
  buf.writeUInt32LE(textRawPtr, secOff + 20);
  // .rdata section header
  buf.write('.rdata\0\0', secOff + 40, 'ascii');
  buf.writeUInt32LE(rdataBytes.length, secOff + 48);
  buf.writeUInt32LE(rdataVaddr, secOff + 52);
  buf.writeUInt32LE(rdataRawSize, secOff + 56);
  buf.writeUInt32LE(rdataRawPtr, secOff + 60);

  textBytes.copy(buf, textRawPtr);
  rdataBytes.copy(buf, rdataRawPtr);

  return { buf, textRawPtr, textVaddr, rdataRawPtr, rdataVaddr };
}

function encodeLeaRip(rex, regBits, insnRva, targetRva) {
  const out = Buffer.alloc(7);
  out[0] = rex;
  out[1] = 0x8d;
  out[2] = 0x05 | ((regBits & 7) << 3);
  out.writeInt32LE(targetRva - (insnRva + 7), 3);
  return out;
}

function runTests() {
  // 1. Multi-client PE64 binary where the first GOCSPX- secret belongs to a DIFFERENT client.
  // Ghép chuỗi lúc chạy để GitHub push protection không nhận nhầm fixture là secret thật.
  const clientIdSuffix = '.apps.googleusercontent.com';
  const cid0 = ['884354919052', 'a'.repeat(31)].join('-') + clientIdSuffix;
  const cid1 = ['1071006060591', 'a'.repeat(32)].join('-') + clientIdSuffix;
  const secretPrefix = 'GOC' + 'SPX-';
  const sec0 = secretPrefix + '0'.repeat(28); // 35 chars
  const sec1 = secretPrefix + '1'.repeat(28); // 35 chars

  // Concatenate strings without null terminators like Go's .rdata to also test 35-char truncation.
  const rdataStr = `${sec0}https://example.com\0${sec1}decoding error\0${cid0}\0${cid1}\0`;
  const rdataBytes = Buffer.from(rdataStr, 'latin1');

  const sec0Off = rdataStr.indexOf(sec0);
  const sec1Off = rdataStr.indexOf(sec1);
  const cid0Off = rdataStr.indexOf(cid0);
  const cid1Off = rdataStr.indexOf(cid1);

  const textVaddr = 0x1000;
  const rdataVaddr = 0x3000;
  const textBytes = Buffer.alloc(512, 0x90);

  // Pair (cid0, sec0) at offset 0x10, 0x20
  encodeLeaRip(0x48, 1, textVaddr + 0x10, rdataVaddr + cid0Off).copy(textBytes, 0x10);
  encodeLeaRip(0x48, 2, textVaddr + 0x20, rdataVaddr + sec0Off).copy(textBytes, 0x20);

  // Adjacent switch-case style: (cid1, sec1) at 0x100, 0x110 AND (cid0, sec0) nearby at 0x180, 0x190
  encodeLeaRip(0x4c, 2, textVaddr + 0x100, rdataVaddr + cid1Off).copy(textBytes, 0x100);
  encodeLeaRip(0x4c, 3, textVaddr + 0x110, rdataVaddr + sec1Off).copy(textBytes, 0x110);
  encodeLeaRip(0x48, 1, textVaddr + 0x180, rdataVaddr + cid0Off).copy(textBytes, 0x180);
  encodeLeaRip(0x48, 2, textVaddr + 0x190, rdataVaddr + sec0Off).copy(textBytes, 0x190);

  const { buf } = buildSyntheticPe64({ textBytes, rdataBytes });

  const defaultResult = scanClientFromBuffer(buf);
  assert.equal(defaultResult.clientId, cid1, 'Should select 1071006060591- clientId');
  assert.equal(defaultResult.clientSecret, sec1, 'Should pair 1071006060591- with sec1, not sec0');

  const overrideResult = scanClientFromBuffer(buf, cid0);
  assert.equal(overrideResult.clientSecret, sec0, 'Should pair cid0 override with sec0');

  // 2. Single-secret non-PE binary fallback
  const nonPeBuf = Buffer.from(`some binary data ${cid1} and ${sec1}trailing`, 'latin1');
  const nonPeResult = scanClientFromBuffer(nonPeBuf);
  assert.equal(nonPeResult.clientId, cid1);
  assert.equal(nonPeResult.clientSecret, sec1);

  console.log('ALL AGY-CLIENT PAIRING TESTS PASSED');
}

runTests();
