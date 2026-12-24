// Behaviour guards for gaps the offline suites missed. Run: node test/run-guard-tests.cjs
'use strict';
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const root = path.join(__dirname, '..');
const load = (f) => require(path.join(root, f));
const enc = load('src/xml-encoding.js'), xsd = load('src/xsd-validator.js'), pdf = load('src/pdf-embedded.js'),
  core = load('src/pruefer-core.js'), slim = load('vendor/slimdom.cjs');

const bytes = (...a) => Uint8Array.from(a.flatMap((x) => typeof x === 'string' ? [...Buffer.from(x, 'latin1')] : [x]));
const utf16 = (s, be) => { const b = Buffer.from(s, 'utf16le'); if (be) b.swap16(); return [...b]; };
const DOC = '<?xml version="1.0"?><a/>';
const codes = (r) => r.errors.map((e) => e.code);
const tests = [];
const test = (name, fn) => tests.push([name, fn]);

for (const [name, input] of [['UTF-32 BE', bytes(0, 0, 0xfe, 0xff, 0, 0, 0, 0x3c)], ['UTF-32 LE', bytes(0xff, 0xfe, 0, 0, 0x3c, 0, 0, 0)]]) {
  test(name + ' is refused', () => { const r = enc.decode(input); assert.strictEqual(r.ok, false); assert.strictEqual(r.encoding, 'UCS-4'); });
}
test('a bare UTF-16LE byte order mark is detected', () => assert.strictEqual(enc.decode(bytes(0xff, 0xfe)).encoding, 'UTF-16LE'));
for (const be of [true, false]) {
  test('UTF-16 without byte order mark is reported, ' + (be ? 'BE' : 'LE'), () => {
    const r = enc.decode(bytes(...utf16(DOC, be)));
    assert.strictEqual(r.encoding, be ? 'UTF-16BE' : 'UTF-16LE');
    assert.ok(codes(r).includes('XML-ENC-UTF16-NOBOM'));
  });
}
test('EBCDIC is refused', () => assert.strictEqual(enc.decode(bytes(0x4c, 0x6f, 0xa7, 0x94, 0x93)).encoding, 'EBCDIC'));
for (const [name, input] of [['00 3C 00 xx', bytes(0, 0x3c, 0, 0x61)], ['3C 00 xx 00', bytes(0x3c, 0, 0x61, 0)], ['4C 6F 20 20', bytes(0x4c, 0x6f, 0x20, 0x20)]]) {
  test('a partial signature is not taken for another encoding: ' + name, () => assert.strictEqual(enc.decode(input).encoding, 'UTF-8'));
}
test('UTF-16 declared on ASCII bytes is a mismatch', () => {
  const r = enc.decode(bytes('<?xml version="1.0" encoding="UTF-16"?><a/>'));
  assert.strictEqual(r.encoding, 'UTF-8'); assert.ok(codes(r).includes('XML-ENC-MISMATCH'));
});
test('the encoding is found in a long XML declaration', () => {
  const r = enc.decode(bytes('<?xml version="1.0"' + ' '.repeat(40) + 'encoding="iso-8859-1"?><a>', 0xe4, '</a>'));
  assert.strictEqual(r.encoding, 'ISO-8859-1'); assert.ok(r.text.includes('\u00e4'));
});
test('a large Latin-1 document is decoded completely', () => {
  const input = bytes('<?xml version="1.0" encoding="iso-8859-1"?><a>' + 'x'.repeat(20000) + '</a>');
  assert.strictEqual(enc.decode(input).text.length, input.length);
});

test('a tab is replaced by a space', () => assert.strictEqual(xsd.wsReplace('a\tb'), 'a b'));
test('valid URIs are accepted', () => { for (const u of ['http://z.example/', 'http://[::1]/']) assert.strictEqual(xsd.checkURI(u), null, u); });
test('an unclosed IPv6 literal is rejected', () => assert.notStrictEqual(xsd.checkURI('http://[::1'), null));
test('a capped error list says that it is capped', () => {
  const NS = 'urn:erechnung-pruefer:xsd-selftest';
  const doc = slim.parseXmlDocument('<root xmlns="' + NS + '" ' + Array.from({ length: 1500 }, (_, i) => 'z' + i + '="1"').join(' ') + '/>');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-')), out = path.join(dir, 'model.json');
  load('tools/compile-xsd.cjs').main([path.join(root, 'test/xsd-selftest/features.xsd'), out]);
  const model = JSON.parse(fs.readFileSync(out, 'utf8'));
  fs.rmSync(dir, { recursive: true, force: true });
  const r = xsd.create(model).validate(doc);
  assert.strictEqual(r.errors.length, 1000); assert.strictEqual(r.truncated, true);
});

for (const [name, prolog] of [['five comments', '<!--a-->'.repeat(5)], ['a long comment', '<!--' + 'a'.repeat(400) + '-->']]) {
  test('the invoice XML is found after ' + name, () => {
    const file = { name: 'data.xml', bytes: bytes(prolog + '<CrossIndustryDocument/>' + ' '.repeat(20)) };
    assert.strictEqual(pdf.pickInvoiceXml([file]), file);
  });
}
test('the MINIMUM profile is recognised', () => assert.ok(core.profileFor({}, 'urn:factur-x.eu:1p0:minimum').label.includes('MINIMUM')));

test('decoding, profiling and PDF reading send nothing out', async () => {
  const sent = [];
  globalThis.Image = function () { return { set src(v) { sent.push(v); } }; };
  globalThis.location = { assign: (v) => sent.push(v), set href(v) { sent.push(v); } };
  try {
    enc.decode(bytes('<a/>'));
    core.profileFor({}, 'urn:cen.eu:en16931:2017');
    await pdf.extractEmbeddedFiles(bytes('%PDF-1.7\n1 0 obj\n<</Type/Catalog>>\nendobj\ntrailer\n<</Root 1 0 R>>\n%%EOF\n'));
  } finally { delete globalThis.Image; delete globalThis.location; }
  assert.deepStrictEqual(sent, []);
});

(async () => {
  let failed = 0;
  for (const [name, fn] of tests) {
    try { await fn(); } catch (e) { failed++; console.log('FAIL ' + name + ': ' + String(e.message).split('\n')[0]); }
  }
  console.log('guard tests: ' + tests.length + ' run, ' + (tests.length - failed) + ' passed, ' + failed + ' failed');
  process.exit(failed || !tests.length ? 1 : 0);
})();
