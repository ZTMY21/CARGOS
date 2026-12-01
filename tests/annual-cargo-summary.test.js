import test from 'node:test';
import assert from 'node:assert/strict';
import { annualCargoSummary } from '../src/annual-cargo-summary.js';
import { annualSentProgress } from '../src/annual-cargo-presentation.js';
import { uniqueCargoDocuments } from '../src/cargo-year.js';

const cargo = (year, code, date, sent = false) => ({
  anioOrigen: year, cargos: [code], periodo: date, sent
});

test('years, six month cutoff, original cargo year and totals update with status', () => {
  const now = new Date('2026-11-30T22:00:00Z');
  const docs = [cargo(2024,'10',null,true), cargo(2025,'11','2025-10-01'),
    cargo(2026,'12','2026-05-29'), cargo(2026,'13','2026-05-31')];
  const summarize = () => annualCargoSummary(uniqueCargoDocuments(docs),now,d=>d.sent);
  let result = summarize();
  assert.deepEqual(result.rows.get('2025'),{upcoming:0,overdue:1,sent:0,unresolved:0});
  assert.deepEqual(result.rows.get('2026'),{upcoming:1,overdue:1,sent:0,unresolved:0});
  docs[1].sent = true; // Shipped in 2026 but counted under the cargo's 2025 period.
  result = summarize();
  assert.deepEqual(result.rows.get('2025'),{upcoming:0,overdue:0,sent:1,unresolved:0});
  assert.equal(result.rows.get('2024').sent,1);
});

test('new Peru year appears automatically and missing recent dates are disclosed', () => {
  const before = annualCargoSummary([],new Date('2027-01-01T04:59:59Z'));
  const after = annualCargoSummary([cargo(2027,'15',null)],new Date('2027-01-01T05:00:00Z'));
  assert.equal(before.rows.has('2027'),false);
  assert.deepEqual(after.rows.get('2027'),{upcoming:0,overdue:0,sent:0,unresolved:1});
  const old = annualCargoSummary([cargo(2021,'16',null)],new Date('2026-11-30T22:00:00Z'));
  assert.equal(old.rows.get('2021').overdue,1);
});

test('annual sent colors change at the exact thresholds and empty years stay neutral', () => {
  const expected=[
    [0,261,'red','0 %'],[65,261,'red','24.9 %'],
    [66,261,'amber','25.3 %'],[130,261,'amber','49.8 %'],
    [131,261,'green','50.2 %'],[208,261,'green','79.7 %'],
    [209,261,'strong','80.1 %'],[171,390,'amber','43.8 %'],
    [2939,3419,'strong','86 %']
  ];
  for(const [sent,total,band,percent] of expected){
    assert.deepEqual(
      {band:annualSentProgress(sent,total).band,percent:annualSentProgress(sent,total).percent},
      {band,percent},`${sent}/${total}`);
  }
  assert.deepEqual(annualSentProgress(0,0),{rate:null,band:'empty',percent:'—'});
});
