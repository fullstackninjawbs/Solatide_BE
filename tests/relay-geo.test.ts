import './helpers/setup';
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { parseRelayCsv, lookupInTable, resetRelayGeoForTests } from '../src/services/analytics/relayGeo';
import { lookupIp, chooseLocation, resetGeoForTests } from '../src/services/analytics/geo';

/**
 * Visitor location for Apple iCloud Private Relay users. Rows copy Apple's published list
 * (https://mask-api.icloud.com/egress-ip-ranges.csv); 104.28.90.34 is the real case: Melbourne in
 * Apple's list, while the free GeoIP database showed the block as Pago Pago, American Samoa.
 */

const CSV = [
  '104.28.90.0/32,AS,,Pago Pago,',
  '104.28.90.1/32,AS,,Pago Pago,',
  '104.28.90.2/32,AU,AU-NSW,Sydney,',
  '104.28.90.34/32,AU,AU-VIC,Melbourne,',
  '172.225.10.0/24,NZ,NZ-AUK,Auckland,',
  '2a02:26f7:b000:4000::/64,US,US-AK,Anchorage,',
  '2a02:26f7:c000::/48,AU,AU-WA,Perth,',
  'garbage line',
  '',
].join('\n');

afterEach(() => { resetRelayGeoForTests(null); resetGeoForTests(); });

test('Apple relay list: each relay IP gets its own location (the reported Melbourne visitor)', () => {
  const t = parseRelayCsv(CSV);
  assert.deepEqual(lookupInTable(t, '104.28.90.34'), { country: 'Australia', countryCode: 'AU', region: 'Victoria', city: 'Melbourne' });
  assert.equal(lookupInTable(t, '104.28.90.0')?.country, 'American Samoa', 'neighbours keep their own location');
  assert.equal(lookupInTable(t, '104.28.90.2')?.city, 'Sydney');
  assert.equal(lookupInTable(t, '104.28.90.33'), null, 'not in the list');
  assert.equal(lookupInTable(t, '172.225.10.200')?.city, 'Auckland', 'a /24 range covers all its addresses');
  assert.equal(lookupInTable(t, '172.225.11.1'), null);
  assert.equal(lookupInTable(t, '8.8.8.8'), null, 'ordinary IPs are not relay IPs');
});

test('Apple relay list: IPv6 ranges', () => {
  const t = parseRelayCsv(CSV);
  assert.equal(lookupInTable(t, '2a02:26f7:b000:4000::1234')?.city, 'Anchorage');
  assert.equal(lookupInTable(t, '2a02:26f7:b000:4000:ffff:ffff:ffff:ffff')?.city, 'Anchorage');
  assert.equal(lookupInTable(t, '2a02:26f7:b000:4001::1'), null);
  assert.deepEqual(lookupInTable(t, '2a02:26f7:c000:12::9'), { country: 'Australia', countryCode: 'AU', region: 'Western Australia', city: 'Perth' });
  assert.equal(lookupInTable(t, '2001:db8::1'), null);
});

test('lookupIp uses the relay list first and says so', async () => {
  resetRelayGeoForTests(parseRelayCsv(CSV));
  assert.deepEqual(await lookupIp('104.28.90.34'), { country: 'Australia', countryCode: 'AU', region: 'Victoria', city: 'Melbourne', source: 'apple_relay' });
  assert.deepEqual(await lookupIp('::ffff:104.28.90.34'), await lookupIp('104.28.90.34'), 'IPv4-mapped form');
  assert.equal(await lookupIp('8.8.8.8'), null, 'no GeoIP database in tests: not a relay IP -> null');
});

test('chooseLocation: a GeoIP country that contradicts the device time zone is not used', () => {
  const melbourneBrowser = { country: 'Australia', region: 'Victoria', city: '' };
  const wrongDb = { country: 'American Samoa', countryCode: 'AS', region: '', city: 'Pago Pago', source: 'geoip' as const };
  assert.deepEqual(chooseLocation(wrongDb, melbourneBrowser), { country: 'Australia', countryCode: '', region: 'Victoria', city: '', method: 'browser' });

  const rightDb = { country: 'Australia', countryCode: 'AU', region: 'Victoria', city: 'Melbourne', source: 'geoip' as const };
  assert.deepEqual(chooseLocation(rightDb, melbourneBrowser), { country: 'Australia', countryCode: 'AU', region: 'Victoria', city: 'Melbourne', method: 'ip' }, 'agreeing: the IP keeps its city');
  assert.equal(chooseLocation(rightDb, { country: 'australia ' })?.method, 'ip', 'case/spacing does not count as a conflict');
  assert.equal(chooseLocation(wrongDb, null)?.country, 'American Samoa', 'no time zone guess: the IP result is all we have');
  assert.equal(chooseLocation(wrongDb, {})?.country, 'American Samoa');
});

test('chooseLocation: Apple\'s own relay location is trusted; no IP match falls back to the time zone', () => {
  const relay = { country: 'Australia', countryCode: 'AU', region: 'Victoria', city: 'Melbourne', source: 'apple_relay' as const };
  assert.equal(chooseLocation(relay, { country: 'New Zealand' })?.city, 'Melbourne');
  assert.equal((chooseLocation(relay, null) as any).source, undefined, 'internal source is not stored');
  assert.deepEqual(chooseLocation(null, { country: 'Australia', region: 'Queensland' }), { country: 'Australia', countryCode: '', region: 'Queensland', city: '', method: 'browser' });
  assert.equal(chooseLocation(null, null), undefined);
});
