export const HORIZONS = ['https://horizon.stellar.org', 'https://horizon.stellar.lobstr.co'];
export const LABR_ISSUER = 'GA7I6SGUHQ26ARNCD376WXV5WSE7VJRX6OEFNFCEGRLFGZWQIV73LABR';
export const CADABR_ISSUER = 'GAWQ5ZMM4S7PX6JE2WERYVSEOXE6TTKYY2BULO7B3QD7LCFWXRCADABR';
const EURMTL_ISSUER = 'GACKTN5DAZGWXRWB2WLM6OPBDHAMT6SJNGLJZPQMEZBUR4JUGBX2UK7V';
export const POUTRU = { code: 'POUTRU', issuer: 'GAS36NRWO35YEZGJTUXHRD7JLZQJGL5LPBSUSBVN6MTK4YG4777W5Q7K' };
const NON_TIME_ASSETS = new Set([
  'EURMTL:' + EURMTL_ISSUER,
  'CADABR:' + CADABR_ISSUER,
  'LABR:' + LABR_ISSUER,
]);
export const UNIT = 10_000_000n;
const HUNDREDTH = UNIT / 100n;
export const MAX_AMOUNT = 9_223_372_036_854_775_807n;
const PAGE_SIZE = 200;
const numberFormat = new Intl.NumberFormat('ru');
export const timeFormat = new Intl.DateTimeFormat('ru', {hour: '2-digit', minute: '2-digit', second: '2-digit'});
export const assetKey = ({code, issuer}) => code + ':' + issuer;
export const shortAddress = address => address.slice(0, 5) + '…' + address.slice(-6);
const ceilDiv = (num, den) => (num + den - 1n) / den;
export const min = (a, b) => a < b ? a : b;
const compare = (a, b) => a === b ? 0 : a < b ? -1 : 1;

export function parseAmount(text) {
  const value = text.trim();
  if (!/^(?:\d{1,12}(?:[.,]\d{0,7})?|[.,]\d{1,7})$/.test(value)) return null;
  const [whole, fraction = ''] = value.split(/[.,]/);
  const amount = BigInt(whole || '0') * UNIT + BigInt(fraction.padEnd(7, '0'));
  return amount <= MAX_AMOUNT ? amount : null;
}

export function formatAmount(amount, grouped = true) {
  const whole = amount / UNIT;
  const fraction = (amount % UNIT).toString().padStart(7, '0').replace(/0+$/, '');
  return (grouped ? numberFormat.format(whole) : whole.toString()) + (fraction ? ',' + fraction : '');
}

export function formatRate(n, d) {
  const rounded = (n * UNIT + d / 2n) / d;
  return rounded > 0n ? formatAmount(rounded) : '< 0,0000001';
}

export function formatRoundedAmount(n, d) {
  const divisor = d * HUNDREDTH;
  const hundredths = (n + divisor / 2n) / divisor;
  return numberFormat.format(hundredths / 100n) + ',' + (hundredths % 100n).toString().padStart(2, '0');
}

function readTimeAsset(asset) {
  if (!/^[A-Za-z0-9]{1,12}$/.test(asset?.asset_code ?? '') ||
      !/^G[A-Z2-7]{55}$/.test(asset?.asset_issuer ?? '')) return null;
  const timeAsset = {code: asset.asset_code, issuer: asset.asset_issuer};
  return NON_TIME_ASSETS.has(assetKey(timeAsset)) ? null : timeAsset;
}

const isLabr = asset => asset?.asset_code === 'LABR' && asset.asset_issuer === LABR_ISSUER;

export function offerUrl(origin, path = '/offers', buying = '') {
  const url = new URL(path, origin);
  url.searchParams.set('limit', String(PAGE_SIZE));
  if (path === '/offers') url.searchParams.set('selling', 'LABR:' + LABR_ISSUER);
  if (buying) url.searchParams.set('buying', buying);
  return url;
}

async function readOffers(origin, path) {
  const url = offerUrl(origin, path);
  const records = new Map();
  for (;;) {
    const response = await fetch(url, {cache: 'no-store', signal: AbortSignal.timeout(8000)});
    if (!response.ok) throw new Error('Horizon HTTP ' + response.status);
    const page = (await response.json())._embedded?.records;
    if (!Array.isArray(page)) throw new Error('Invalid Horizon response');
    for (const record of page) records.set(record.id, record);
    if (page.length < PAGE_SIZE) return [...records.values()];
    const cursor = page.at(-1)?.paging_token;
    if (!/^\d+$/.test(cursor ?? '') || url.searchParams.get('cursor') === cursor) {
      throw new Error('Invalid Horizon cursor');
    }
    url.searchParams.set('cursor', cursor);
  }
}

async function readLabrPrices(origin) {
  const url = new URL('/order_book', origin);
  url.search = new URLSearchParams({
    selling_asset_type: 'credit_alphanum4', selling_asset_code: 'LABR', selling_asset_issuer: LABR_ISSUER,
    buying_asset_type: 'credit_alphanum12', buying_asset_code: 'EURMTL', buying_asset_issuer: EURMTL_ISSUER,
    limit: '1',
  });
  const response = await fetch(url, {cache: 'no-store', signal: AbortSignal.timeout(8000)});
  if (!response.ok) throw new Error('Horizon HTTP ' + response.status);
  const {bids, asks} = await response.json();
  if (!Array.isArray(bids) || !Array.isArray(asks)) throw new Error('Invalid Horizon order book');
  return {bid: readPrice(bids[0]), ask: readPrice(asks[0])};
}

export function buildCatalog(market, fund) {
  const known = new Map();
  function add(asset) {
    const key = assetKey(asset);
    if (!known.has(key)) known.set(key, {...asset, offers: [], fundSales: []});
    return known.get(key);
  }
  add(POUTRU);
  for (const record of fund) {
    const asset = isLabr(record.buying) ? readTimeAsset(record.selling) : null;
    if (!asset) continue;
    const offer = readOrder(record);
    if (offer) add(asset).fundSales.push(offer);
  }
  for (const record of market) {
    const asset = isLabr(record.selling) ? readTimeAsset(record.buying) : null;
    if (!asset) continue;
    const offer = readOrder(record);
    if (offer) add(asset).offers.push(offer);
  }
  for (const asset of known.values()) {
    asset.offers.sort(compareOrders);
    asset.fundSales.sort(compareOrders);
  }
  return known;
}

function readPrice(record) {
  const {n, d} = record?.price_r ?? {};
  if (!Number.isSafeInteger(n) || !Number.isSafeInteger(d) || n <= 0 || d <= 0) return null;
  return {n: BigInt(n), d: BigInt(d)};
}

function readOrder(record) {
  const amount = parseAmount(record.amount);
  const price = readPrice(record);
  if (!amount || !price) return null;
  return {...price, amount, seller: record.seller, id: BigInt(record.id)};
}

function compareOrders(a, b) {
  return compare(a.n * b.d, b.n * a.d) || compare(a.id, b.id);
}

function findEuroRate(market) {
  let best = null;
  for (const record of market) {
    if (!isLabr(record.selling) || record.buying?.asset_code !== 'EURMTL' ||
        record.buying.asset_issuer !== EURMTL_ISSUER) continue;
    const offer = readOrder(record);
    if (offer && (!best || compareOrders(offer, best) < 0)) best = offer;
  }
  return best;
}

export const buyCapacity = offer => ceilDiv(offer.amount * offer.n, offer.d);

export function quote(offers, amount) {
  let remaining = amount;
  let received = 0n;
  for (const offer of offers) {
    const taken = min(offer.amount, remaining * offer.d / offer.n);
    if (taken === 0n) continue;
    remaining -= ceilDiv(taken * offer.n, offer.d);
    received += taken;
    if (remaining === 0n) break;
  }
  return {remaining, received};
}

export function catalogEntries(catalog) {
  const tokens = [...catalog.values()].sort((a, b) => a.code.localeCompare(b.code) || a.issuer.localeCompare(b.issuer));
  const codeCounts = new Map();
  for (const token of tokens) {
    const code = token.code.toLowerCase();
    codeCounts.set(code, (codeCounts.get(code) ?? 0) + 1);
  }
  return tokens.map(asset => ({
    asset,
    label: codeCounts.get(asset.code.toLowerCase()) === 1 ? asset.code : asset.code + ' · ' + shortAddress(asset.issuer),
  }));
}

export async function loadMarket() {
  let market;
  let origin;
  for (const provider of HORIZONS) {
    try {
      market = await readOffers(provider, '/offers');
      origin = provider;
      break;
    } catch (error) {
      console.warn('Stellar Horizon ' + provider, error);
    }
  }
  if (!market) throw new Error('Stellar Horizon unavailable');

  const [fund, euroQuotes] = await Promise.all([
    readOffers(origin, '/accounts/' + LABR_ISSUER + '/offers').catch(() => null),
    readLabrPrices(origin).catch(() => null),
  ]);
  return {
    catalog: buildCatalog(market, fund ?? []),
    fundAvailable: fund !== null,
    origin,
    receivedAt: new Date(),
    euroQuotes,
    euroRate: euroQuotes ? euroQuotes.ask : findEuroRate(market),
  };
}
