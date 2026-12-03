// Token Launch Radar — the valuation model.
//
// One sealed snapshot in, one ranked board out. The board ranks every protocol in the snapshot that
// records no token and is not a wrapped, staked, bridged or exchange product of a token that already
// trades (the house watchlist rule, without its $50M floor): the 40 watchlist protocols plus every
// earlier one the radar exists to find. Protocols whose token already trades are never ranked; they
// form the calibration set the model's multiples are measured from, and the dashboard shows them apart.
//
// Implied value — what a token launch would be worth if the protocol's record stayed as it is — is
// built only from the snapshot's own figures:
//
//   implied = TVL x category multiple x growth adj. x age adj. x breadth adj.
//
//   category multiple  the median market-cap/TVL of traded-token protocols in the same category,
//                      measured from this snapshot with each comparable's multiple winsorised to
//                      [0.01, 3] so one outlier cannot dominate, then shrunk toward the global
//                      median by sample size: (n x category median + 6 x global median) / (n + 6),
//                      clamped [0.02, 2.5]. A category with no traded comparable takes the global
//                      median.
//   growth adj.        1 + 0.4 x clamp(change_7d, -50, 100) / 100   (unreported change: 1)
//   age adj.           0.7 + 0.3 x (1 - exp(-age_days / 540))       (unknown age: 365 days)
//   breadth adj.       1 + 0.03 x min(chains - 1, 6)
//
// No protocol name is special-cased: the same function scores every row, and every input is a field
// of the sealed snapshot. The dashboard states this formula, the measured multiples and each row's
// build-up, so a reader can reproduce any rank by hand.

export interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

export const MODEL_VERSION = 'radar-2.0';

export const MODEL = {
  shrink_k: 6,
  comp_multiple_floor: 0.01,
  comp_multiple_cap: 3,
  multiple_min: 0.02,
  multiple_max: 2.5,
  growth_weight: 0.4,
  growth_floor: -50,
  growth_cap: 100,
  age_base: 0.7,
  age_span: 0.3,
  age_tau_days: 540,
  unknown_age_days: 365,
  breadth_step: 0.03,
  breadth_max_steps: 6,
} as const;

export interface CategoryMultiple {
  category: string;
  multiple: number;
  median: number | null;
  comps: number;
}

export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  listed_at: string | null;
  age_days: number | null;
  watchlist: boolean;
  tier: string;
  confidence: string;
  readiness: number;
  implied_value_usd: number;
  model: {
    category_multiple: number;
    category_median: number | null;
    category_comps: number;
    base_value_usd: number;
    growth_multiplier: number;
    age_multiplier: number;
    breadth_multiplier: number;
  };
  farm_steps: string[];
}

export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  tvl_usd: number;
  mcap_usd: number;
  multiple: number;
  change_7d: number | null;
}

export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model_version: string;
  model: typeof MODEL;
  global_median_multiple: number;
  multiples: CategoryMultiple[];
  stats: {
    protocols_scanned: number;
    pre_token_found: number;
    watchlist_size: number;
    board_size: number;
    early_size: number;
    traded_comps: number;
    total_implied_usd: number;
  };
  rows: BoardRow[];
  live: LiveRow[];
  category_comps: Record<string, LiveRow[]>;
}

export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

const DAY_MS = 86_400_000;
const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;
const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n));

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** Whole days from a listing date to the snapshot date; null when either is absent or unreadable. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

/** A protocol records no token when all three token fields are null. */
export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

const EXCLUDED_CATEGORIES = new Set([
  'Bridge',
  'Canonical Bridge',
  'Liquid Staking',
  'Liquid Restaking',
  'Restaked BTC',
  'CEX',
]);
const EXCHANGE_PREFIXES = ['Binance', 'Coinbase', 'Bybit', 'Kraken', 'Bitget', 'OKX', 'Bitfinex', 'Gemini'];
const VERSIONED_NAME = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;

/**
 * Whether the board may rank a protocol: it records no token and is not a wrapped, staked, bridged
 * or exchange product of a token that already trades — the watchlist rule with the TVL floor removed.
 */
export function isRankable(p: SnapshotProtocol): boolean {
  if (!isPreToken(p)) return false;
  if (p.category !== null && EXCLUDED_CATEGORIES.has(p.category)) return false;
  if (VERSIONED_NAME.test(p.name)) return false;
  if (WRAPPED_WORD.test(p.name)) return false;
  if (EXCHANGE_PREFIXES.some((x) => p.name.startsWith(x))) return false;
  return true;
}

/** The traded-token calibration set: protocols with a recorded market cap and positive TVL. */
export function tradedComps(snapshot: Snapshot): SnapshotProtocol[] {
  return snapshot.protocols.filter((p) => p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0);
}

/** One comparable's market-cap/TVL multiple, winsorised so a single outlier cannot dominate. */
function compMultiple(p: SnapshotProtocol): number {
  return clamp(p.mcap_usd! / p.tvl_usd, MODEL.comp_multiple_floor, MODEL.comp_multiple_cap);
}

/** Category multiples measured from the calibration set, shrunk toward the global median. */
export function categoryMultiples(snapshot: Snapshot): { globalMedian: number; byCategory: Map<string, CategoryMultiple>; table: CategoryMultiple[] } {
  const comps = tradedComps(snapshot);
  const globalMedian = median(comps.map(compMultiple));
  const groups = new Map<string, number[]>();
  for (const p of comps) {
    const key = p.category ?? 'Uncategorised';
    const list = groups.get(key) ?? [];
    list.push(compMultiple(p));
    groups.set(key, list);
  }
  const categories = new Set<string>();
  for (const p of snapshot.protocols) categories.add(p.category ?? 'Uncategorised');
  const byCategory = new Map<string, CategoryMultiple>();
  for (const category of categories) {
    const values = groups.get(category) ?? [];
    const med = values.length > 0 ? median(values) : null;
    const shrunk = med === null ? globalMedian : (values.length * med + MODEL.shrink_k * globalMedian) / (values.length + MODEL.shrink_k);
    byCategory.set(category, {
      category,
      multiple: round4(clamp(shrunk, MODEL.multiple_min, MODEL.multiple_max)),
      median: med === null ? null : round4(med),
      comps: values.length,
    });
  }
  const table = [...byCategory.values()]
    .filter((m) => m.comps > 0)
    .sort((a, b) => b.multiple - a.multiple || (a.category < b.category ? -1 : 1));
  return { globalMedian: round4(globalMedian), byCategory, table };
}

export interface Scored {
  p: SnapshotProtocol;
  age: number | null;
  multiple: CategoryMultiple;
  base: number;
  growthMult: number;
  ageMult: number;
  breadthMult: number;
  implied: number;
  readiness: number;
}

/** Score one protocol: the implied launch value and a 0-100 readiness reading of the same record. */
export function scoreProtocol(p: SnapshotProtocol, asOf: string, multiple: CategoryMultiple): Scored {
  const age = ageDays(asOf, p.listed_at);
  const base = p.tvl_usd * multiple.multiple;
  const growth = p.change_7d === null ? 0 : clamp(p.change_7d, MODEL.growth_floor, MODEL.growth_cap);
  const growthMult = 1 + (growth / 100) * MODEL.growth_weight;
  const ageForModel = age ?? MODEL.unknown_age_days;
  const ageMult = MODEL.age_base + MODEL.age_span * (1 - Math.exp(-ageForModel / MODEL.age_tau_days));
  const breadthMult = 1 + MODEL.breadth_step * Math.min(Math.max(p.chains.length - 1, 0), MODEL.breadth_max_steps);
  const implied = Math.max(1, Math.round(base * growthMult * ageMult * breadthMult));

  const tvlScore = clamp((Math.log10(Math.max(p.tvl_usd, 1)) - 6) / 3.3, 0, 1);
  const ageScore = clamp(ageForModel / 1095, 0, 1);
  const growthScore = p.change_7d === null ? 0.4 : clamp((p.change_7d + 20) / 60, 0, 1);
  const breadthScore = clamp((p.chains.length - 1) / 5, 0, 1);
  const readiness = Math.round(100 * (0.4 * tvlScore + 0.25 * ageScore + 0.2 * growthScore + 0.15 * breadthScore));

  return { p, age, multiple, base, growthMult, ageMult, breadthMult, implied, readiness };
}

/** A plain-English tier from TVL scale: how proven the protocol's deposit base is. */
export function tierFor(tvl: number): string {
  if (tvl >= 250_000_000) return 'Launch-grade';
  if (tvl >= 50_000_000) return 'Established';
  if (tvl >= 15_000_000) return 'Emerging';
  return 'Early';
}

/** How much of the record the model could actually read: reported growth, listing date, comparables. */
export function confidenceFor(p: SnapshotProtocol, comps: number): string {
  const full = p.change_7d !== null && p.listed_at !== null;
  if (full && comps >= 5) return 'High';
  if (full) return 'Medium';
  return 'Low';
}

// ---------------------------------------------------------------- farm plans

/** Typical cost of one transaction on a chain, in words a farmer can budget with. */
function gasFor(chain: string): { label: string; weekly: string } {
  const c = chain.toLowerCase();
  if (c === 'ethereum') return { label: 'about $8 of gas', weekly: 'about $8 of gas' };
  if (c === 'bitcoin') return { label: 'about $4 of network fees', weekly: 'about $4 of network fees' };
  if (c === 'solana') return { label: 'under $0.10 of fees', weekly: 'under $0.10 of fees' };
  if (c === 'tron') return { label: 'about $1 of energy fees', weekly: 'about $1 of energy fees' };
  if (c.includes('hyperliquid')) return { label: 'about $0.50 of fees', weekly: 'about $0.50 of fees' };
  if (['arbitrum', 'optimism', 'base', 'polygon', 'avalanche', 'bsc', 'binance', 'linea', 'scroll', 'zksync era', 'mantle', 'blast', 'mode', 'ink', 'sonic', 'berachain', 'monad', 'sei', 'sui', 'aptos', 'near', 'starknet'].includes(c)) {
    return { label: 'about $0.30 of gas', weekly: 'about $0.30 of gas' };
  }
  return { label: 'about $1 of gas', weekly: 'about $1 of gas' };
}

/** Position size that registers without dominating the farm: scaled to the protocol's deposit base. */
function capitalFor(tvl: number): number {
  if (tvl >= 1_000_000_000) return 500;
  if (tvl >= 250_000_000) return 250;
  if (tvl >= 50_000_000) return 100;
  if (tvl >= 15_000_000) return 50;
  return 25;
}

/** Qualifying window: younger protocols get a longer hold so activity spans more than one snapshot. */
function holdDaysFor(age: number | null): number {
  if (age === null) return 60;
  if (age < 180) return 90;
  if (age < 365) return 60;
  return 45;
}

interface FarmActions {
  core: string;
  second: string;
  weekly: string;
}

/** The three category actions a farm plan is built from, in the protocol's own terms. */
function actionsFor(p: SnapshotProtocol, capital: number, chain: string): FarmActions {
  const c = (p.category ?? '').toLowerCase();
  const name = p.name;
  if (c.includes('risk curator') || c.includes('curator')) {
    return {
      core: `Deposit $${capital} of USDC into a ${name} curated vault on ${chain}, choosing the vault whose strategy page names its markets and risk limits.`,
      second: `Read the curator's latest risk report for that vault and note the markets it lends to, so you know what your deposit funds.`,
      weekly: `Check the vault's APY and allocation once a week and top up or trim by $10 to stay an active depositor.`,
    };
  }
  if (c.includes('allocator') || c.includes('capital')) {
    return {
      core: `Deposit $${capital} of USDC into a ${name} allocator vault on ${chain} and keep the vault shares in the same wallet.`,
      second: `Open the vault's allocation view and record which strategies it routes to and the fee it takes.`,
      weekly: `Check the allocation weekly; if it rotates into a strategy you do not want, move the deposit to a plainer vault.`,
    };
  }
  if (c.includes('lend')) {
    return {
      core: `Supply $${capital} of USDC to ${name} on ${chain} and leave the supply earning.`,
      second: `Borrow $20 of a second asset against the supply, then repay it the same day, so the wallet shows both sides of the market.`,
      weekly: `Supply or withdraw $10 once a week and check the supply rate has not collapsed.`,
    };
  }
  if (c.includes('cdp') || c.includes('stable')) {
    return {
      core: `Mint $${capital} of ${name}'s stablecoin against collateral on ${chain}, keeping the collateral ratio at least 1.8x.`,
      second: `Put half the minted stablecoin to work in one of the protocol's own savings or pool products.`,
      weekly: `Check the collateral ratio weekly and add $10 of collateral whenever it drifts toward 1.5x.`,
    };
  }
  if (c.includes('dex') || c.includes('liquidity manager')) {
    return {
      core: `Provide $${capital} of liquidity to ${name}'s busiest stablecoin pool on ${chain}, split evenly between the pair.`,
      second: `Make two swaps of about $25 through the same pool so the wallet shows trading as well as liquidity.`,
      weekly: `Swap $25 once a week and re-check the pool's fee tier and depth before adding more.`,
    };
  }
  if (c.includes('derivative') || c.includes('perpetual')) {
    return {
      core: `Deposit $${capital} of USDC as margin on ${name} and open one small, hedged position you can hold without watching it.`,
      second: `Close and reopen the position once at a similar size so the account shows round-trip trading volume.`,
      weekly: `Trade about $${Math.max(50, capital)} of notional volume each week and keep margin usage under a quarter of the deposit.`,
    };
  }
  if (c.includes('rwa')) {
    return {
      core: `Mint or buy $${capital} of ${name}'s tokenised yield asset on ${chain} and hold it in the farming wallet.`,
      second: `Read the asset's latest attestation or reserve report and note the yield source and redemption terms.`,
      weekly: `Check the reported yield weekly; add $10 only while the attestation stays current.`,
    };
  }
  if (c.includes('basis')) {
    return {
      core: `Deposit $${capital} of USDC into a ${name} basis-trade vault on ${chain}, accepting that returns track funding rates.`,
      second: `Read how the vault hedges its spot leg and what happens to the deposit if funding turns negative.`,
      weekly: `Check the vault's funding income weekly and halve the position if it pays negative for two weeks running.`,
    };
  }
  if (c.includes('restak') || c.includes('collateral market')) {
    return {
      core: `Restake $${capital} of a liquid staking token through ${name} on ${chain} and delegate it to one named operator.`,
      second: `Read the slashing terms for the services your stake secures and keep the operator choice to the lowest-risk option.`,
      weekly: `Check the operator's status weekly and re-delegate only if it is jailed or its commission jumps.`,
    };
  }
  if (c.includes('yield') || c.includes('farm')) {
    return {
      core: `Deposit $${capital} into ${name}'s main yield vault on ${chain} and switch on auto-compounding if it is offered.`,
      second: `Trace where the vault's yield comes from on its strategy page; leave only if the source is fees or interest you can name.`,
      weekly: `Harvest or top up $10 weekly so the position stays active across snapshots.`,
    };
  }
  if (c.includes('prediction')) {
    return {
      core: `Fund the wallet with $${capital} and place one small position on ${name}'s most liquid market.`,
      second: `Settle or close that position and place a second one, so the wallet shows completed market activity.`,
      weekly: `Place one $10 position a week on markets you can price, never on ones you are guessing at.`,
    };
  }
  if (c.includes('chain')) {
    return {
      core: `Bridge $${capital} of USDC onto ${name} and use two of its native apps in the first week.`,
      second: `Hold a small balance of the chain's gas asset and make one transaction on three different days.`,
      weekly: `Make one transaction a week on the chain, rotating between its lending, swap and staking apps.`,
    };
  }
  if (c.includes('staking pool') || c.includes('staking')) {
    return {
      core: `Stake $${capital} of the chain's staking asset through ${name} on ${chain} and keep the receipt token.`,
      second: `Check the pool's validator set and commission, and note the unstaking period before you need the funds.`,
      weekly: `Claim or restake rewards weekly so the staking balance keeps moving.`,
    };
  }
  if (c.includes('insurance')) {
    return {
      core: `Buy $${capital} of cover from ${name} on ${chain} for a protocol you actually use, and keep the policy active.`,
      second: `Read the claim conditions once, in full, so you know what the cover would and would not pay.`,
      weekly: `Check the cover price weekly and renew before it lapses.`,
    };
  }
  if (c.includes('index')) {
    return {
      core: `Mint $${capital} of ${name}'s index units on ${chain} and hold them in the farming wallet.`,
      second: `Read the index methodology and note its constituents and rebalance schedule.`,
      weekly: `Check the index composition weekly and add $10 after each rebalance.`,
    };
  }
  return {
    core: `Deposit $${capital} of USDC into ${name}'s core product on ${chain} and keep the position open.`,
    second: `Use the product's second feature once, such as a swap, a borrow or a vote, so the wallet shows breadth of use.`,
    weekly: `Make one qualifying action a week, such as a deposit, a swap or a vote, and check the position still earns.`,
  };
}

function step(text: string, cost: string, time: string): string {
  let s = `${text} Cost: ${cost}. Time: ${time}.`;
  if (s.length > 600) s = `${s.slice(0, 596)}...`;
  if (s.length < 20) s = `${s} Keep the position open and check the protocol's own page.`;
  return s;
}

/**
 * A protocol's farm plan: seven concrete steps derived from its own record — category actions,
 * chain-priced gas, a capital tier from its TVL and a hold window from its age. Every step states
 * what it costs and how long it takes.
 */
export function farmSteps(p: SnapshotProtocol, age: number | null): string[] {
  const chain = p.chains.length > 0 ? p.chains[0]! : 'its main chain';
  const gas = gasFor(chain);
  const capital = capitalFor(p.tvl_usd);
  const hold = holdDaysFor(age);
  const a = actionsFor(p, capital, chain);
  const secondChain = p.chains.length > 1 ? p.chains[1]! : null;
  const steps = [
    step(
      `Open a fresh wallet for this farm alone, fund it on ${chain}, and keep its seed phrase offline and its balance separate from your main wallet.`,
      `${gas.label} for the first transaction`,
      '5 minutes',
    ),
    step(a.core, `$${capital} of capital plus ${gas.label}`, '15 minutes to set up'),
    step(a.second, gas.label, '10 minutes'),
    step(a.weekly, `${gas.weekly} each week`, '10 minutes a week'),
  ];
  if (secondChain !== null) {
    steps.push(
      step(
        `Repeat the core deposit at half size on ${secondChain}, so the wallet is active on more than one of the protocol's chains.`,
        `$${Math.round(capital / 2)} of capital plus ${gasFor(secondChain).label}`,
        '15 minutes, once',
      ),
    );
  }
  steps.push(
    step(
      `Hold the position for at least ${hold} days, and once a month check the protocol's TVL trend and audit status; exit early if TVL falls by half or an audit flags a critical issue.`,
      `the $${capital} stays deposited; no extra fees`,
      `${hold} days, with a 10-minute monthly check`,
    ),
    step(
      `When the protocol publishes points, a checker or a claim, use only the link on its own site or app, and never pay a fee to claim.`,
      'nothing to check; a claim costs one transaction',
      '10 minutes when it matters',
    ),
    step(
      `Keep a farm log with the wallet address, dates, amounts and transaction hashes, so the position can be repeated, proven or unwound cleanly.`,
      'nothing but the log',
      '5 minutes per entry',
    ),
  );
  return steps;
}

// ---------------------------------------------------------------- board

/** The ranked board: every rankable pre-token protocol, strongest implied value first. */
export function buildBoard(snapshot: Snapshot): { rows: BoardRow[]; multiples: ReturnType<typeof categoryMultiples> } {
  const multiples = categoryMultiples(snapshot);
  const watchlist = new Set(snapshot.watchlist);
  const scored = snapshot.protocols
    .filter(isRankable)
    .map((p) => scoreProtocol(p, snapshot.as_of, multiples.byCategory.get(p.category ?? 'Uncategorised')!));
  scored.sort(
    (a, b) =>
      b.implied - a.implied ||
      b.p.tvl_usd - a.p.tvl_usd ||
      (a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0),
  );
  const rows: BoardRow[] = scored.map((s, i) => ({
    rank: i + 1,
    slug: s.p.slug,
    name: s.p.name,
    category: s.p.category,
    chains: s.p.chains,
    tvl_usd: s.p.tvl_usd,
    change_7d: s.p.change_7d,
    listed_at: s.p.listed_at,
    age_days: s.age,
    watchlist: watchlist.has(s.p.slug),
    tier: tierFor(s.p.tvl_usd),
    confidence: confidenceFor(s.p, s.multiple.comps),
    readiness: s.readiness,
    implied_value_usd: s.implied,
    model: {
      category_multiple: s.multiple.multiple,
      category_median: s.multiple.median,
      category_comps: s.multiple.comps,
      base_value_usd: Math.round(s.base),
      growth_multiplier: round4(s.growthMult),
      age_multiplier: round4(s.ageMult),
      breadth_multiplier: round4(s.breadthMult),
    },
    farm_steps: farmSteps(s.p, s.age),
  }));
  return { rows, multiples };
}

/** The traded-token comparables, largest market cap first, for the dashboard's calibration view. */
export function liveRows(snapshot: Snapshot, limit = 30): LiveRow[] {
  return tradedComps(snapshot)
    .sort((a, b) => b.mcap_usd! - a.mcap_usd! || (a.slug < b.slug ? -1 : 1))
    .slice(0, limit)
    .map(toLiveRow);
}

function toLiveRow(p: SnapshotProtocol): LiveRow {
  return {
    slug: p.slug,
    name: p.name,
    category: p.category,
    tvl_usd: p.tvl_usd,
    mcap_usd: p.mcap_usd!,
    multiple: round4(p.mcap_usd! / p.tvl_usd),
    change_7d: p.change_7d,
  };
}

/** The largest traded comparables of each category, so a detail view can name its own evidence. */
export function categoryComps(snapshot: Snapshot, perCategory = 5): Record<string, LiveRow[]> {
  const groups = new Map<string, SnapshotProtocol[]>();
  for (const p of tradedComps(snapshot)) {
    const key = p.category ?? 'Uncategorised';
    const list = groups.get(key) ?? [];
    list.push(p);
    groups.set(key, list);
  }
  const out: Record<string, LiveRow[]> = {};
  for (const key of [...groups.keys()].sort()) {
    out[key] = groups
      .get(key)!
      .sort((a, b) => b.mcap_usd! - a.mcap_usd! || (a.slug < b.slug ? -1 : 1))
      .slice(0, perCategory)
      .map(toLiveRow);
  }
  return out;
}

/** Everything the dashboard renders, computed from the snapshot in one pass. */
export function buildRadar(snapshot: Snapshot): { board: BoardRow[]; radar: RadarData } {
  const { rows, multiples } = buildBoard(snapshot);
  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model_version: MODEL_VERSION,
    model: MODEL,
    global_median_multiple: multiples.globalMedian,
    multiples: multiples.table,
    stats: {
      protocols_scanned: snapshot.protocols.length,
      pre_token_found: rows.length,
      watchlist_size: snapshot.watchlist.length,
      board_size: rows.length,
      early_size: rows.filter((r) => !r.watchlist).length,
      traded_comps: tradedComps(snapshot).length,
      total_implied_usd: rows.reduce((sum, r) => sum + r.implied_value_usd, 0),
    },
    rows,
    live: liveRows(snapshot),
    category_comps: categoryComps(snapshot),
  };
  return { board: rows, radar };
}

/** Why a board is not one the gate will take, or null. Mirrors the gate's board checks. */
export function boardIssue(rows: BoardRow[], snapshot: Snapshot): string | null {
  if (rows.length < 100 || rows.length > 4000) return `the board holds ${rows.length} rows, outside 100..4000`;
  const known = new Set(snapshot.protocols.map((p) => p.slug));
  const seen = new Set<string>();
  for (const r of rows) {
    if (!known.has(r.slug)) return `${r.slug} is not a protocol in the snapshot`;
    if (seen.has(r.slug)) return `${r.slug} appears twice`;
    seen.add(r.slug);
    if (r.name.trim().length === 0) return `${r.slug} has no name`;
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0 || r.implied_value_usd > 100_000_000_000_000) {
      return `${r.slug} has implied value ${r.implied_value_usd}`;
    }
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) return `${r.slug} has ${r.farm_steps.length} farm steps`;
    for (const s of r.farm_steps) {
      const t = s.trim();
      if (t.length < 20 || t.length > 600) return `${r.slug} has a farm step of ${t.length} characters`;
    }
  }
  const missing = snapshot.watchlist.filter((s) => !seen.has(s));
  if (missing.length > 0) return `the board misses ${missing.length} watchlist slugs: ${missing.slice(0, 5).join(', ')}`;
  const ranks = rows.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  const byRank = [...rows].sort((a, b) => a.rank - b.rank);
  for (let i = 1; i < byRank.length; i++) {
    if (byRank[i]!.implied_value_usd > byRank[i - 1]!.implied_value_usd) return `rank ${i + 1} outranks rank ${i} on implied value`;
  }
  if (byRank.length >= 2 && byRank[0]!.implied_value_usd === byRank[byRank.length - 1]!.implied_value_usd) {
    return 'every row shares one implied value: a board that ranks nothing by value is not a ranking';
  }
  return null;
}

/** The snapshot out of a file's text, refused unless it is the shape the model scores. */
export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot.json is not JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new SnapshotError('snapshot.json is not a JSON object');
  const o = raw as Record<string, unknown>;
  if (typeof o.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.as_of)) throw new SnapshotError('snapshot.json has no as_of date');
  if (typeof o.source !== 'string') throw new SnapshotError('snapshot.json has no source');
  if (typeof o.floor_usd !== 'number' || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0) throw new SnapshotError('snapshot.json has no floor_usd');
  if (!Array.isArray(o.protocols)) throw new SnapshotError('snapshot.json has no protocols array');
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string')) throw new SnapshotError('snapshot.json has no watchlist of slugs');
  const protocols = o.protocols.map((v, i) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new SnapshotError(`snapshot.json's protocol ${i} is not an object`);
    const p = v as Record<string, unknown>;
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number' || !Number.isFinite(p.tvl_usd)) {
      throw new SnapshotError(`snapshot.json's protocol ${i} lacks a slug, a name or a TVL`);
    }
    return {
      slug: p.slug,
      name: p.name,
      category: typeof p.category === 'string' ? p.category : null,
      chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
      tvl_usd: p.tvl_usd,
      change_7d: typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : null,
      mcap_usd: typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) ? p.mcap_usd : null,
      listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
      gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
      symbol: typeof p.symbol === 'string' ? p.symbol : null,
    };
  });
  return {
    as_of: o.as_of,
    source: o.source,
    floor_usd: o.floor_usd,
    protocols,
    watchlist: o.watchlist as string[],
  };
}

/** The dashboard's dataset as one script: written beside the page, loaded with no fetch and no network. */
export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}
