/**
 * Location for visitors using Apple iCloud Private Relay (many iPhone / Safari users).
 *
 * Private Relay hides the visitor's real IP behind a relay IP. Apple publishes, per relay IP, the
 * location it stands for (https://mask-api.icloud.com/egress-ip-ranges.csv). Generic GeoIP
 * databases (DB-IP Lite) give whole blocks of relay IPs one location, which can even be the wrong
 * country: 104.28.90.34 is Melbourne in Apple's list but its block starts with Pago Pago
 * (American Samoa). So relay IPs are looked up here first, in a local copy of Apple's list.
 *
 * The list (~12 MB) is downloaded by the server itself (on first use if missing, then daily by the
 * 'apple-relay-ranges' scheduled job) and checked locally: no visitor IP is sent anywhere.
 * APPLE_RELAY_RANGES_PATH = where the copy is kept (default data/apple-relay-egress.csv).
 * APPLE_RELAY_RANGES=off disables it (the GeoIP database alone is used, as before).
 */
import fs from 'fs';
import path from 'path';
import net from 'net';
import type { GeoLocation } from './geo';

export const APPLE_RELAY_URL = 'https://mask-api.icloud.com/egress-ip-ranges.csv';

const AU_STATES: Record<string, string> = {
  'AU-NSW': 'New South Wales', 'AU-VIC': 'Victoria', 'AU-QLD': 'Queensland', 'AU-WA': 'Western Australia',
  'AU-SA': 'South Australia', 'AU-TAS': 'Tasmania', 'AU-ACT': 'Australian Capital Territory', 'AU-NT': 'Northern Territory',
};

let countryNames: Intl.DisplayNames | null = null;
function countryName(code: string): string {
  try {
    countryNames ??= new Intl.DisplayNames(['en'], { type: 'region' });
    return countryNames.of(code) || code;
  } catch {
    return code;
  }
}

/** Sorted, non-overlapping ranges; each points at an entry in `places`. */
interface Table {
  v4Start: Uint32Array; v4End: Uint32Array; v4Place: Uint32Array;
  v6Start: BigUint64Array; v6End: BigUint64Array; v6Place: Uint32Array; // top 64 bits (Apple's IPv6 ranges are /64 or wider)
  places: GeoLocation[];
}

let table: Table | null = null;
let loading: Promise<void> | null = null;
let loadedMtime = 0;
let lastStatCheck = 0;
let downloadStarted = false;

const disabled = () => (process.env.APPLE_RELAY_RANGES || '').trim().toLowerCase() === 'off';
export const relayRangesPath = () =>
  (process.env.APPLE_RELAY_RANGES_PATH || '').trim() || path.join(process.cwd(), 'data', 'apple-relay-egress.csv');

function ipv4ToInt(ip: string): number {
  const p = ip.split('.').map(Number);
  return ((p[0] << 24) >>> 0) + (p[1] << 16) + (p[2] << 8) + p[3];
}

/** Top 64 bits of an IPv6 address. */
function ipv6High(ip: string): bigint {
  let [head, tail] = ip.split('::');
  const h = head ? head.split(':') : [];
  const t = tail !== undefined ? (tail ? tail.split(':') : []) : [];
  // Embedded IPv4 at the end only affects the low 64 bits
  const groups = tail !== undefined ? [...h, ...Array(8 - h.length - t.length).fill('0'), ...t] : h;
  let v = 0n;
  for (let i = 0; i < 4; i++) v = (v << 16n) + BigInt(parseInt(groups[i] || '0', 16) || 0);
  return v;
}

/** Parses Apple's CSV (`prefix,country,region,city,`). Exported for tests. */
export function parseRelayCsv(csv: string): Table {
  const placeIndex = new Map<string, number>();
  const places: GeoLocation[] = [];
  const v4: Array<[number, number, number]> = [];
  const v6: Array<[bigint, bigint, number]> = [];
  for (const line of csv.split('\n')) {
    const [prefix, cc, region, city] = line.trim().split(',');
    if (!prefix || !cc || !prefix.includes('/')) continue;
    const key = `${cc}|${region || ''}|${city || ''}`;
    let idx = placeIndex.get(key);
    if (idx === undefined) {
      idx = places.length;
      placeIndex.set(key, idx);
      places.push({ country: countryName(cc), countryCode: cc, region: (region && AU_STATES[region]) || '', city: city || '' });
    }
    const [addr, lenStr] = prefix.split('/');
    const len = Number(lenStr);
    if (net.isIPv4(addr) && len >= 0 && len <= 32) {
      const start = len === 0 ? 0 : (ipv4ToInt(addr) & ((0xffffffff << (32 - len)) >>> 0)) >>> 0;
      const size = 2 ** (32 - len);
      v4.push([start, start + size - 1, idx]);
    } else if (net.isIPv6(addr) && len >= 0 && len <= 64) {
      const mask = len === 0 ? 0n : ((1n << 64n) - 1n) ^ ((1n << BigInt(64 - len)) - 1n);
      const start = ipv6High(addr) & mask;
      v6.push([start, start + (1n << BigInt(64 - len)) - 1n, idx]);
    }
  }
  v4.sort((a, b) => a[0] - b[0]);
  v6.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return {
    v4Start: Uint32Array.from(v4, (r) => r[0]), v4End: Uint32Array.from(v4, (r) => r[1]), v4Place: Uint32Array.from(v4, (r) => r[2]),
    v6Start: BigUint64Array.from(v6, (r) => r[0]), v6End: BigUint64Array.from(v6, (r) => r[1]), v6Place: Uint32Array.from(v6, (r) => r[2]),
    places,
  };
}

/** Last range starting at or before `x`, if it contains `x`. */
function find<T extends number | bigint>(starts: ArrayLike<T>, ends: ArrayLike<T>, x: T): number {
  let lo = 0, hi = starts.length - 1, hit = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (starts[mid] <= x) { hit = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return hit >= 0 && x <= ends[hit] ? hit : -1;
}

/** Looks an IP up in a parsed table. Exported for tests. */
export function lookupInTable(t: Table, ip: string): GeoLocation | null {
  if (net.isIPv4(ip)) {
    const i = find(t.v4Start, t.v4End, ipv4ToInt(ip));
    return i >= 0 ? t.places[t.v4Place[i]] : null;
  }
  if (net.isIPv6(ip)) {
    const i = find(t.v6Start, t.v6End, ipv6High(ip));
    return i >= 0 ? t.places[t.v6Place[i]] : null;
  }
  return null;
}

/** Downloads Apple's list and replaces the local copy atomically (scheduled daily). */
export async function refreshAppleRelayRanges(): Promise<{ ok: boolean; ranges?: number; skipped?: string }> {
  if (disabled()) return { ok: false, skipped: 'APPLE_RELAY_RANGES=off' };
  const file = relayRangesPath();
  const res = await fetch(APPLE_RELAY_URL, { signal: AbortSignal.timeout(120_000) });
  if (!res.ok) throw new Error(`Apple relay list download failed: HTTP ${res.status}`);
  const csv = await res.text();
  const ranges = (csv.match(/\n/g) || []).length;
  // A truncated or wrong download must never replace a good copy
  if (ranges < 10_000 || !/^[0-9a-f:.]+\/\d+,[A-Z]{2},/i.test(csv)) throw new Error(`Apple relay list looks wrong (${ranges} lines) — kept the existing copy`);
  await fs.promises.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  await fs.promises.writeFile(tmp, csv);
  await fs.promises.rename(tmp, file);
  lastStatCheck = 0; // reload on the next lookup
  return { ok: true, ranges };
}

async function load(file: string, mtime: number): Promise<void> {
  try {
    const t = parseRelayCsv(await fs.promises.readFile(file, 'utf8'));
    table = t;
    loadedMtime = mtime;
    console.log(`[Geo] Apple Private Relay list loaded: ${t.v4Start.length + t.v6Start.length} ranges`);
  } catch (err: any) {
    console.error(`[Geo] could not read the Apple Private Relay list: ${err?.message}`);
  }
}

/** Keeps the table current: loads it, reloads after the daily refresh, downloads it if missing. */
async function ensureLoaded(): Promise<void> {
  const now = Date.now();
  if (loading) return loading;
  if (table && now - lastStatCheck < 10 * 60 * 1000) return;
  lastStatCheck = now;
  const file = relayRangesPath();
  let mtime = 0;
  try { mtime = (await fs.promises.stat(file)).mtimeMs; } catch { /* missing */ }
  if (!mtime) {
    // First run on this server: fetch it in the background (lookups use the GeoIP database meanwhile)
    if (!downloadStarted && process.env.NODE_ENV !== 'test') {
      downloadStarted = true;
      refreshAppleRelayRanges()
        .then((r) => console.log(`[Geo] Apple Private Relay list downloaded: ${JSON.stringify(r)}`))
        .catch((err) => { downloadStarted = false; console.error(`[Geo] ${err?.message}`); });
    }
    return;
  }
  if (mtime !== loadedMtime) {
    loading = load(file, mtime).finally(() => { loading = null; });
    return loading;
  }
}

/** Location of an Apple Private Relay IP, or null when the IP is not a relay IP (or the list is unavailable). */
export async function lookupRelayIp(ip: string): Promise<GeoLocation | null> {
  if (disabled()) return null;
  await ensureLoaded();
  return table ? lookupInTable(table, ip) : null;
}

/** Test helper. */
export function resetRelayGeoForTests(t: Table | null = null): void {
  table = t;
  loading = null;
  loadedMtime = t ? Number.MAX_SAFE_INTEGER : 0;
  lastStatCheck = t ? Date.now() : 0;
  downloadStarted = false;
}
