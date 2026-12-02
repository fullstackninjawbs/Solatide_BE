import './helpers/setup';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assessAddress } from '../src/services/addressValidation.service';

/**
 * Address check decisions (pure function, no Google call). Result shapes copy real Google Address
 * Validation responses; street details are made up.
 */

const comp = (componentType: string, text: string, extra: Record<string, any> = {}) =>
  ({ componentType, componentName: { text }, confirmationLevel: 'CONFIRMED', ...extra });

const clean = (overrides: Record<string, any> = {}) => ({
  verdict: { inputGranularity: 'PREMISE', validationGranularity: 'PREMISE', geocodeGranularity: 'PREMISE', addressComplete: true, possibleNextAction: 'ACCEPT' },
  address: {
    postalAddress: { regionCode: 'AU', postalCode: '6111', administrativeArea: 'WA', locality: 'Kelmscott', addressLines: ['10 Bundalla Ct'] },
    addressComponents: [comp('street_number', '10'), comp('route', 'Bundalla Court'), comp('locality', 'Kelmscott'),
      comp('administrative_area_level_1', 'WA'), comp('postal_code', '6111'), comp('country', 'Australia')],
  },
  geocode: { placeTypes: ['premise'] },
  ...overrides,
});

test('two suburbs/postcodes in one address (order SLT1769508B): manual review, never a one-click fix', () => {
  // Street line said "Kelmscott WA 6111", the suburb/postcode fields said "Armadale 6112".
  const input = { street1: '10 Bundalla Court', street2: 'Kelmscott WA 6111', city: 'Armadale', state: 'WA', zip: '6112', country: 'AU' };
  const result = {
    verdict: { inputGranularity: 'PREMISE', validationGranularity: 'PREMISE', geocodeGranularity: 'PREMISE', hasUnconfirmedComponents: true, possibleNextAction: 'FIX' },
    address: {
      // Google keeps the leftover suburb as an extra address line: this is how "Armadale" got into the suggestion
      postalAddress: { regionCode: 'AU', postalCode: '6111', administrativeArea: 'WA', locality: 'Kelmscott', addressLines: ['Armadale', '10 Bundalla Ct'] },
      addressComponents: [comp('street_number', '10'), comp('route', 'Bundalla Court'),
        comp('locality', 'Kelmscott', { unexpected: true }), comp('administrative_area_level_1', 'WA'),
        comp('postal_code', '6111', { unexpected: true }),
        comp('locality', 'Armadale', { unexpected: true, confirmationLevel: 'UNCONFIRMED_AND_SUSPICIOUS' }),
        comp('postal_code', '6112', { unexpected: true }), comp('country', 'Australia')],
    },
  };
  const a = assessAddress(input, result);
  assert.equal(a.needsReview, true);
  assert.equal(a.suggestedAddress, null, 'no one-click correction when the address conflicts');
  assert.match(a.validationMessage, /two different suburbs "Kelmscott" and "Armadale" and postcodes "6111" and "6112"/);
  assert.match(a.validationMessage, /check with the customer/);
});

test('a clean, confirmed address is accepted and never "corrected" into Google\'s spelling', () => {
  const a = assessAddress({ street1: '10 Bundalla Court', city: 'Kelmscott', state: 'Western Australia', zip: '6111' }, clean());
  assert.equal(a.needsReview, false);
  assert.equal(a.isValid, true);
  assert.equal(a.suggestedAddress, null);
  assert.equal(a.validationMessage, 'Address is valid');
  assert.equal(a.possibleMissingUnit, false);
});

test('Google changed the suburb: manual review, no one-click fix', () => {
  const r = clean();
  r.address.addressComponents[2] = comp('locality', 'Kelmscott', { replaced: true });
  const a = assessAddress({ street1: '10 Bundalla Court', city: 'Armadale', state: 'WA', zip: '6111' }, r);
  assert.equal(a.needsReview, true);
  assert.equal(a.suggestedAddress, null);
  assert.match(a.validationMessage, /suburb "Armadale" does not match .*\(Google found "Kelmscott"\)/);
});

test('wrong postcode only (suburb and street confirmed): one-click fix to the right postcode', () => {
  const r = clean();
  r.address.addressComponents[4] = comp('postal_code', '6111', { replaced: true });
  const a = assessAddress({ street1: '10 Bundalla Court', city: 'Kelmscott', state: 'WA', zip: '6112' }, r);
  assert.equal(a.needsReview, true);
  assert.equal(a.suggestedAddress?.zip, '6111');
  assert.equal(a.suggestedAddress?.city, 'Kelmscott');
  assert.match(a.validationMessage, /postcode does not match the suburb/);
});

test('missing piece flagged, but a suggestion that only changes "Court" to "Ct" is not shown', () => {
  const r = clean();
  (r.address as any).missingComponentTypes = ['subpremise'];
  const a = assessAddress({ street1: '10 Bundalla Court', city: 'Kelmscott', state: 'WA', zip: '6111' }, r);
  assert.equal(a.needsReview, true);
  assert.match(a.validationMessage, /missing apartment\/unit number/);
  assert.equal(a.suggestedAddress, null, 'same address in a different spelling is not a fix');
});

test('Google asks for a unit number: flagged for review', () => {
  const r = clean();
  r.verdict.possibleNextAction = 'CONFIRM_ADD_SUBPREMISES';
  const a = assessAddress({ street1: '10 Bundalla Court', city: 'Kelmscott', state: 'WA', zip: '6111' }, r);
  assert.equal(a.needsReview, true);
  assert.match(a.validationMessage, /building with several units/);
});

test('building with several units and no unit entered: soft hint only (label not blocked)', () => {
  const r = clean({ geocode: { placeTypes: ['subpremise'] } });
  r.verdict.geocodeGranularity = 'SUB_PREMISE';
  const a = assessAddress({ street1: '200 Example Street', city: 'Melbourne', state: 'VIC', zip: '3000' }, r);
  assert.equal(a.possibleMissingUnit, true);
  assert.equal(a.needsReview, false, 'a hint, not a block');

  // A unit was entered: no hint
  const withUnit = clean({ geocode: { placeTypes: ['subpremise'] } });
  withUnit.address.addressComponents.unshift(comp('subpremise', 'Unit 2', { confirmationLevel: 'UNCONFIRMED_BUT_PLAUSIBLE' }));
  assert.equal(assessAddress({ street1: 'Unit 2 10 Bundalla Court', city: 'Kelmscott', state: 'WA', zip: '6111' }, withUnit).possibleMissingUnit, false);
});
