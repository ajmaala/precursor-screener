// Quick, independent check of two trader claims on the shared minute dataset
// (src/lib/study/market-minutes.ts). Prints plain numbers; writes nothing.
//   node scripts/quick-claims.mjs
// Claim A: "the biggest runners push up until ~9:50, pull back, then peak around 11:50."
// Claim B: "how it opens, the volume and how long it takes to go up help find winners."
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
process.chdir(root);
const { createJiti } = await import(pathToFileURL(path.join(root, "node_modules", "jiti", "lib", "jiti.mjs")).href);
const jiti = createJiti(pathToFileURL(root + path.sep).href, { alias: { "@": path.join(root, "src") } });
const mm = await jiti.import(path.join(root, "src", "lib", "study", "market-minutes.ts"));

const { rows, datesCovered } = await mm.loadCandidateDays();
const pct = (x, d = 1) => (Number.isFinite(x) ? `${(x * 100).toFixed(d)}%` : "n/a");
const q = (xs, p) => {
  const s = xs.filter(Number.isFinite).sort((a, b) => a - b);
  if (!s.length) return NaN;
  const pos = (s.length - 1) * p;
  const lo = Math.floor(pos);
  return s[lo] + (s[Math.ceil(pos)] - s[lo]) * (pos - lo);
};
const med = (xs) => q(xs, 0.5);
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);
const share = (xs, f) => (xs.length ? xs.filter(f).length / xs.length : NaN);
const rthOf = (bars) => bars.filter((b) => b.m >= 570 && b.m < 960);
const label = (m) => mm.minuteLabel(m);

console.log(`sessions ${datesCovered.length} (${datesCovered[0]}..${datesCovered.at(-1)}), stock-days ${rows.length}`);

// ---------------------------------------------------------------------------------------------
// Claim A: shape of the day for the biggest runners
const WINDOWS = [
  ["09:30-09:40", 570, 580],
  ["09:40-10:00", 580, 600],
  ["10:00-11:00", 600, 660],
  ["11:00-12:30", 660, 750],
  ["12:30-14:00", 750, 840],
  ["14:00-16:00", 840, 960],
];
const MARKS = [575, 580, 585, 590, 595, 600, 615, 630, 660, 690, 710, 720, 750, 780, 840, 900, 960];

function swing(rth, drop) {
  // First swing high: the running high at the moment price first trades `drop` below it.
  let high = -Infinity;
  let highM = 0;
  for (let i = 0; i < rth.length; i++) {
    const b = rth[i];
    if (b.h > high) {
      high = b.h;
      highM = b.m;
      if (b.c > high * (1 - drop)) continue; // same bar: only count if it closed down that far
    }
    if (b.l <= high * (1 - drop)) {
      let low = b.l;
      let lowM = b.m;
      let later = false;
      let laterM = null;
      for (let j = i; j < rth.length; j++) {
        if (rth[j].h > high && rth[j].m > highM) {
          later = true;
          laterM = rth[j].m;
          break;
        }
        if (rth[j].l < low) {
          low = rth[j].l;
          lowM = rth[j].m;
        }
      }
      return { highM, high, lowM, depth: low / high - 1, later, laterM };
    }
  }
  return null; // never pulled back that far from a running high
}

function claimA(name, group) {
  const s = group.map((r) => r.session);
  console.log(`\n=== A: ${name} (n=${group.length})`);
  console.log(
    "high of day by window: " +
      WINDOWS.map(([l, a, b]) => `${l} ${pct(share(s, (x) => x.hodMinute >= a && x.hodMinute < b), 0)}`).join(" | ")
  );
  console.log(
    `  11:30-12:10 specifically: ${pct(share(s, (x) => x.hodMinute >= 690 && x.hodMinute < 730))} (evenly spread would be ${pct(40 / 390)});` +
      ` median time of high ${label(Math.round(med(s.map((x) => x.hodMinute))))}, 25th-75th pct ${label(Math.round(q(s.map((x) => x.hodMinute), 0.25)))}-${label(Math.round(q(s.map((x) => x.hodMinute), 0.75)))}`
  );
  const paths = group.map((r) => new Map(mm.pathFromOpen(r.bars, 5).map((p) => [p.minute, p])));
  console.log(
    "median % from open: " + MARKS.map((m) => `${label(m)} ${pct(med(paths.map((p) => p.get(m)?.pct ?? NaN)), 0)}`).join(" | ")
  );
  console.log(
    "mean   % from open: " + MARKS.map((m) => `${label(m)} ${pct(mean(paths.map((p) => p.get(m)?.pct ?? 0)), 0)}`).join(" | ")
  );
  for (const drop of [0.05, 0.03, 0.08]) {
    const sw = group.map((r) => ({ sw: swing(rthOf(r.bars), drop), hod: r.session.hodMinute }));
    const withSw = sw.filter((x) => x.sw);
    const fade = sw.filter((x) => x.hod < 585); // high in the first 15 minutes
    const pushDip = withSw.filter((x) => x.sw.highM < 615 && x.sw.later && x.hod >= 600);
    const straight = sw.filter((x) => x.hod >= 585 && (!x.sw || x.sw.highM === x.hod));
    const users = withSw.filter((x) => x.sw.highM >= 580 && x.sw.highM < 600 && x.hod >= 690 && x.hod < 730);
    const usersLoose = withSw.filter((x) => x.sw.highM >= 575 && x.sw.highM < 615 && x.hod >= 660 && x.hod < 750);
    console.log(
      `pullback ${pct(drop, 0)}: first swing high median ${label(Math.round(med(withSw.map((x) => x.sw.highM))))}, ` +
        `median dip ${pct(med(withSw.map((x) => x.sw.depth)))}, dip low at ${label(Math.round(med(withSw.map((x) => x.sw.lowM))))}, ` +
        `later traded above that first high ${pct(share(withSw, (x) => x.sw.later), 0)}`
    );
    console.log(
      `   shapes: high in first 15 min then never beaten ${pct(fade.length / sw.length, 0)} | early push (before 10:15), dip, later higher high ${pct(pushDip.length / sw.length, 0)} | ` +
        `no early dip, high later ${pct(straight.length / sw.length, 0)} | exact claim (first high 9:40-10:00, day high 11:30-12:10) ${pct(users.length / sw.length)} | loose (9:35-10:15, 11:00-12:30) ${pct(usersLoose.length / sw.length)}`
    );
  }
}

const tradeable = rows.filter((r) => r.candidate.reasons.includes("gap10") && r.session.pmVolume >= 50_000);
claimA("ran +50% or more from the open", rows.filter((r) => r.session.hodFromOpenPct >= 0.5));
claimA("ran +100% or more from the open", rows.filter((r) => r.session.hodFromOpenPct >= 1));
claimA("ran +30% or more from the open", rows.filter((r) => r.session.hodFromOpenPct >= 0.3));
claimA("all gappers (opened +10%, 50k+ pre-market shares)", tradeable);

// ---------------------------------------------------------------------------------------------
// Claim B: opening action. Everything below uses only what is known at the entry time.
function opening(r, mark) {
  const rth = rthOf(r.bars);
  const open = r.session.open;
  const cut = 570 + mark;
  const before = rth.filter((b) => b.m < cut);
  const after = rth.filter((b) => b.m >= cut);
  if (before.length === 0 || after.length < 10) return null;
  const entry = after[0].o; // the first trade at or after the mark: a price you could get
  const hi = Math.max(...before.map((b) => b.h));
  const hiM = before.find((b) => b.h === hi).m;
  const vol = before.reduce((a, b) => a + b.v, 0);
  const pv = before.reduce((a, b) => a + ((b.h + b.l + b.c) / 3) * b.v, 0);
  const priceAt = (m) => {
    const upTo = after.filter((b) => b.m < m);
    return upTo.length ? upTo[upTo.length - 1].c : entry;
  };
  return {
    date: r.candidate.date,
    ret: entry / open - 1,
    brokePm: r.session.pmHigh !== null && hi > r.session.pmHigh,
    volVsPm: r.session.pmVolume > 0 ? vol / r.session.pmVolume : NaN,
    aboveVwap: vol > 0 ? entry > pv / vol : false,
    lastHighAge: cut - hiM, // minutes since the last new high
    nearHigh: entry >= hi * 0.97,
    remHigh: Math.max(...after.map((b) => b.h)) / entry - 1,
    remLow: Math.min(...after.map((b) => b.l)) / entry - 1,
    close: after[after.length - 1].c / entry - 1,
    at1150: priceAt(710) / entry - 1,
    fromOpenClose: r.session.closeFromOpenPct,
  };
}

function line(name, xs, key = "close") {
  if (xs.length === 0) return `  ${name.padEnd(58)} n=0`;
  return (
    `  ${name.padEnd(58)} n=${String(xs.length).padStart(4)} | later high >=+20% ${pct(share(xs, (x) => x.remHigh >= 0.2), 0).padStart(4)} >=+50% ${pct(share(xs, (x) => x.remHigh >= 0.5), 0).padStart(4)}` +
    ` | ended above entry ${pct(share(xs, (x) => x[key] > 0), 0).padStart(4)} | mean ${pct(mean(xs.map((x) => x[key]))).padStart(6)} median ${pct(med(xs.map((x) => x[key]))).padStart(6)}` +
    ` | median worst dip ${pct(med(xs.map((x) => x.remLow))).padStart(6)}`
  );
}

for (const mark of [5, 15, 30]) {
  const o = tradeable.map((r) => opening(r, mark)).filter(Boolean);
  console.log(`\n=== B: entry at ${label(570 + mark)} (${mark} minutes after the open), held to the close; gappers n=${o.length}`);
  console.log(line("everyone (no filter)", o));
  console.log(line(`down more than 5% since the open`, o.filter((x) => x.ret < -0.05)));
  console.log(line(`down 0-5%`, o.filter((x) => x.ret >= -0.05 && x.ret < 0)));
  console.log(line(`up 0-5%`, o.filter((x) => x.ret >= 0 && x.ret < 0.05)));
  console.log(line(`up 5-10%`, o.filter((x) => x.ret >= 0.05 && x.ret < 0.1)));
  console.log(line(`up more than 10%`, o.filter((x) => x.ret >= 0.1)));
  console.log(line(`already traded above the pre-market high`, o.filter((x) => x.brokePm)));
  console.log(line(`not above the pre-market high`, o.filter((x) => !x.brokePm)));
  console.log(line(`opening volume > 30% of all pre-market volume`, o.filter((x) => x.volVsPm > 0.3)));
  console.log(line(`opening volume < 10% of pre-market volume`, o.filter((x) => x.volVsPm < 0.1)));
  console.log(line(`still at the highs (within 3%), last new high < 3 min ago`, o.filter((x) => x.nearHigh && x.lastHighAge <= 3)));
  console.log(line(`high was set in the first 5 min and not beaten since`, o.filter((x) => mark > 5 && x.lastHighAge >= mark - 5)));
  const confirm = o.filter((x) => x.ret > 0.05 && x.brokePm && x.aboveVwap && x.nearHigh);
  console.log(line(`CONFIRMED: up 5%+, above PM high, above VWAP, at the highs`, confirm));
  console.log(line(`  ... same, sold at 11:50 instead of the close`, confirm, "at1150"));
  // Earlier 60% of sessions vs later 40%, so the rule is not judged only on hindsight.
  const dates = [...new Set(o.map((x) => x.date))].sort();
  const split = dates[Math.floor(dates.length * 0.6)];
  console.log(line(`  ... earlier sessions (before ${split})`, confirm.filter((x) => x.date < split)));
  console.log(line(`  ... later sessions (${split} on)`, confirm.filter((x) => x.date >= split)));
}

const all = tradeable.map((r) => r.session);
console.log(
  `\n=== Baseline: buy every gapper at 9:30, sell at the close (n=${all.length}): ended above the open ${pct(share(all, (x) => x.closeFromOpenPct > 0), 0)}, ` +
    `mean ${pct(mean(all.map((x) => x.closeFromOpenPct)))}, median ${pct(med(all.map((x) => x.closeFromOpenPct)))}; high >=+20% ${pct(share(all, (x) => x.hodFromOpenPct >= 0.2), 0)}, >=+50% ${pct(share(all, (x) => x.hodFromOpenPct >= 0.5), 0)}`
);

// ---------------------------------------------------------------------------------------------
// Exit rules from the 9:30 open, on 1-minute bars. When a stop and a target are both touched in
// the same bar the stop is assumed to fill first. Stops are assumed to fill at the stop price,
// which is optimistic on fast drops. No costs or slippage.
function simulate(r, tp, sl, exitMinute = 960) {
  const rth = rthOf(r.bars);
  const entry = r.session.open;
  let last = entry;
  for (const b of rth) {
    if (b.m >= exitMinute) break;
    if (sl !== null && b.l <= entry * (1 - sl)) return -sl;
    if (tp !== null && b.h >= entry * (1 + tp)) return tp;
    last = b.c;
  }
  return last / entry - 1;
}

const RULES = [
  ["hold to the close, no stop", null, null, 960],
  ["sell at 10:00", null, null, 600],
  ["sell at 11:50", null, null, 710],
  ["stop -10%, else close", null, 0.1, 960],
  ["target +20%, stop -10%", 0.2, 0.1, 960],
  ["target +20%, stop -20%", 0.2, 0.2, 960],
  ["target +50%, stop -10%", 0.5, 0.1, 960],
  ["target +50%, stop -20%", 0.5, 0.2, 960],
  ["target +50%, no stop", 0.5, null, 960],
  ["target +100%, stop -20%", 1, 0.2, 960],
];

function exits(name, group) {
  console.log(`\n=== Exit rules, bought at the 9:30 open: ${name} (n=${group.length})`);
  for (const [ruleName, tp, sl, m] of RULES) {
    const res = group.map((r) => simulate(r, tp, sl, m));
    const hitTp = tp === null ? NaN : share(res, (x) => x === tp);
    const hitSl = sl === null ? NaN : share(res, (x) => x === -sl);
    console.log(
      `  ${ruleName.padEnd(28)} mean ${pct(mean(res)).padStart(6)} | median ${pct(med(res)).padStart(6)} | won ${pct(share(res, (x) => x > 0), 0).padStart(4)}` +
        ` | hit target ${pct(hitTp, 0).padStart(4)} | stopped out ${pct(hitSl, 0).padStart(4)} | after 1% costs: mean ${pct(mean(res) - 0.01).padStart(6)}`
    );
  }
}

exits("all gappers (opened +10%, 50k+ pre-market shares)", tradeable);
exits("doubled pre-market (pre-market high +100% or more)", tradeable.filter((r) => (r.session.pmHighPct ?? 0) >= 1));
exits("pre-market high +30% to +100%", tradeable.filter((r) => (r.session.pmHighPct ?? 0) >= 0.3 && (r.session.pmHighPct ?? 0) < 1));
exits("health stocks only", tradeable.filter((r) => ["Health Technology", "Health Services"].includes(r.candidate.sector)));
const dts = [...new Set(tradeable.map((r) => r.candidate.date))].sort();
const cut = dts[Math.floor(dts.length * 0.6)];
exits(`all gappers, earlier sessions (before ${cut})`, tradeable.filter((r) => r.candidate.date < cut));
exits(`all gappers, later sessions (${cut} on)`, tradeable.filter((r) => r.candidate.date >= cut));
