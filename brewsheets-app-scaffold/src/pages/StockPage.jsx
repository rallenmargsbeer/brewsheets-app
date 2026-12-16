import { lazy, Suspense, useEffect, useMemo, useState } from 'react'
import { listStock, refreshStock, mapStockProduct, guessFormat, kegSize, mirrorsLm, productFinder, SOURCE_LABEL } from '../lib/stock'
import { loadIncoming, loadUnentered, beerMatch, weeksOfCover, coverThroughGaps } from '../lib/incoming'
import { useBrewPlan, BrewPlanTable, CapacityTable, planNote } from '../components/BrewPlan'
import { DEFAULT_COVER_WEEKS } from '../lib/forecast'
import BeerDot from '../components/BeerDot.jsx'

// The stock-over-time graph (and its chart library) only loads when a beer is clicked.
const StockHistory = lazy(() => import('../components/StockHistory.jsx'))

const when = (iso) => (iso ? new Date(iso).toLocaleString('en-AU', { timeZone: 'Australia/Perth', dateStyle: 'medium', timeStyle: 'short' }) : 'never')
const num = (n) => (n ? Math.round(n).toLocaleString() : '')
const DAY = 86400000
const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / DAY)
// Fixed beer order for the stock tables: litres sold in the 12 months to Oct 2026 (Unleashed
// sales orders), most first. Kept as is so the sheet never reshuffles; beers not listed go
// after these, A to Z.
const BEER_ORDER = ['ITP', 'Mermid', 'Megsy', 'Kolsch', 'Pale Ale', 'Drift XPA', 'Draught', 'River Dog', 'Red IPA', 'Stout', 'Beyond the Pines', 'Pink Pony', 'Brown', 'English Bitter', 'Lager', 'Wander', '8 Ball', 'Grape Expectations', 'Czech Pilsner', 'Panther Cream Whisky', 'Panther Cream Blueberry & Coffee', 'Margarita Cocktail', 'Panther Cream']
const beerRank = (beer) => { const i = BEER_ORDER.findIndex((b) => b.toLowerCase() === (beer ?? '').toLowerCase()); return i < 0 ? BEER_ORDER.length : i }
const byFixedOrder = (a, b) => beerRank(a.beer) - beerRank(b.beer) || a.beer.localeCompare(b.beer) || (b.size ?? 0) - (a.size ?? 0)

const isLmWholesale = (customer) => /liquid\s*mix.*wholesale/i.test(customer ?? '')

// Columns: each Unleashed warehouse, then the two Liquid Mix accounts.
const locationKey = (it) => (it.source === 'unleashed' ? `unleashed|${it.location}` : it.source)
// The one-page meeting handout leaves out this location (and some columns, marked np).
const PRINT_HIDE_LOC = /YBC/i
const locationLabel = (key) => (key.startsWith('unleashed|') ? key.slice(10).replace(/ MRBC Brewery$/, '') : SOURCE_LABEL[key])

// Core range if Unleashed can't be read for the sub-group.
const CORE_FALLBACK = ['ITP', 'Kolsch', 'Lager', 'Draught', 'Megsy', 'Mermid', 'Pale Ale', 'Red IPA', 'River Dog', 'Stout', 'Brown', 'Drift XPA']

const TABLES = [
  { key: 'cube', title: 'Cubes', note: '16 × 375 mL', match: (r) => r.format === 'cube' },
  { key: 'keg', title: '50 L kegs', match: (r) => r.format === 'keg' && r.size === 50 },
  { key: 'kegsmall', title: '20 L & 30 L kegs', match: (r) => r.format === 'keg' && r.size !== 50, sizes: true },
]

// Settings kept in this browser.
function useSetting(name, initial) {
  const [v, setV] = useState(() => {
    try { const s = localStorage.getItem('stock.' + name); return s == null ? initial : JSON.parse(s) } catch { return initial }
  })
  const set = (x) => { setV(x); try { localStorage.setItem('stock.' + name, JSON.stringify(x)) } catch { /* not saved */ } }
  return [v, set]
}

// A weeks-of-cover bar.
function CoverBar({ weeks, target }) {
  const w = weeks ?? 0
  return (
    <div className={`stock-bar ${coverClass(w, target)}`}>
      <div style={{ width: `${Math.min(100, (w / (target * 3)) * 100)}%` }} />
      <span>{w >= 26 ? '26+' : w < 10 ? w.toFixed(1) : Math.round(w)}</span>
    </div>
  )
}

function coverClass(weeks, target) {
  if (weeks == null) return 'none'
  if (weeks < target) return 'low'
  if (weeks < target + 2) return 'mid'
  return 'ok'
}

export default function StockPage() {
  const [data, setData] = useState(null)
  const [error, setError] = useState(null)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState(null)
  const [showUnmapped, setShowUnmapped] = useState(false)
  const [graph, setGraph] = useState(null)
  const [windowWeeks, setWindowWeeks] = useSetting('window', 8)
  const [coverFrom, setCoverFrom] = useSetting('coverFrom', 'forecast')

  const [incoming, setIncoming] = useState([])
  const load = () => listStock().then(setData).catch((e) => setError(e.message))
  // Packaging already on the schedule counts towards cover from its day.
  // Scheduled packaging, plus anything packed but not entered in Unleashed yet (counted from today).
  useEffect(() => {
    Promise.all([loadUnentered().catch(() => []), loadIncoming().catch(() => [])]).then(([a, b]) => setIncoming([...a, ...b]))
  }, [])
  useEffect(() => { load() }, [])
  // Forecast demand and the brew plan (next 3 months) for the meeting.
  const { plan, capacity, fc } = useBrewPlan(3, data)
  // Flag beers under the stock-holding goal (set on the Forecast page).
  const target = fc?.coverWeeks ?? DEFAULT_COVER_WEEKS

  async function refresh() {
    setBusy(true)
    setMsg(null)
    try {
      const r = await refreshStock()
      const bad = Object.entries(r.results).filter(([, v]) => /error|failed/.test(v))
      setMsg(bad.length ? { bad: true, text: bad.map(([k, v]) => `${SOURCE_LABEL[k] ?? k}: ${v}`).join(' · ') } : { bad: false, text: 'Stock and sales refreshed.' })
    } catch (e) {
      setMsg({ bad: true, text: e.message })
    }
    setBusy(false)
    load()
  }

  const view = useMemo(() => {
    if (!data) return null
    const find = productFinder(data.products)
    const counted = data.items.filter((it) => !mirrorsLm(it))
    const locations = [...new Set(counted.map(locationKey))].sort((a, b) => {
      const rank = (k) => (k.startsWith('unleashed|') ? 0 : k === 'transit' ? 1 : k === 'lm_3pl' ? 2 : 3)
      return rank(a) - rank(b) || a.localeCompare(b)
    })

    // Stock per beer and format (kegs split by size), by location.
    const rows = new Map() // "beer|format|size" -> row
    const lineKey = (p, code, description) => `${p.beer}|${p.format}|${p.format === 'keg' ? kegSize(code, description) : ''}`
    const rowOf = (k) => {
      if (!rows.has(k)) {
        const [beer, format, size] = k.split('|')
        rows.set(k, { key: k, beer, format, size: size ? Number(size) : null, at: {}, total: 0, sold: 0, toLm: 0, lmDep: null })
      }
      return rows.get(k)
    }
    const unmapped = []
    for (const it of counted) {
      const p = find(it.source, it.code, it.alt_code)
      if (!p) { if (it.available || it.on_hand) unmapped.push(it); continue }
      const r = rowOf(lineKey(p, it.code, it.description ?? ''))
      const loc = locationKey(it)
      r.at[loc] = (r.at[loc] ?? 0) + Number(it.available)
      r.total += Number(it.available)
    }

    // Sales over the chosen window: everyone but LM Wholesale (their onward sales come from depletion).
    const today = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10)
    const from = new Date(Date.parse(today) - windowWeeks * 7 * DAY).toISOString().slice(0, 10)
    const toLmByDay = new Map() // "beer|format" -> [{ date, qty }]
    for (const s of data.sales) {
      if (s.sale_date <= from) continue
      const p = find('unleashed', s.code)
      if (!p) continue
      const k = lineKey(p, s.code)
      const r = rowOf(k)
      if (isLmWholesale(s.customer)) {
        r.toLm += Number(s.qty)
        toLmByDay.set(k, [...(toLmByDay.get(k) ?? []), { date: s.sale_date, qty: Number(s.qty) }])
      } else r.sold += Number(s.qty)
    }

    // LM Wholesale depletion from daily snapshots: yesterday's stock + what we sold them - today's.
    const snaps = new Map() // "beer|format" -> Map(date -> qty)
    for (const h of data.history) {
      if (h.snap_date <= from) continue
      const p = find('lm_wholesale', h.code, h.alt_code)
      if (!p) continue
      // LM Wholesale's number codes don't carry a size: they're 50 L kegs.
      const k = lineKey(p, h.code)
      const m = snaps.get(k) ?? new Map()
      m.set(h.snap_date, (m.get(h.snap_date) ?? 0) + Number(h.available))
      snaps.set(k, m)
    }
    let historyDays = 0
    for (const [k, m] of snaps) {
      const dates = [...m.keys()].sort()
      if (dates.length < 2) continue
      const span = daysBetween(dates[0], dates[dates.length - 1])
      historyDays = Math.max(historyDays, span)
      if (span < 14) continue
      let dep = 0
      for (let i = 1; i < dates.length; i++) {
        const inflow = (toLmByDay.get(k) ?? []).filter((x) => x.date > dates[i - 1] && x.date <= dates[i]).reduce((a, x) => a + x.qty, 0)
        dep += Math.max(0, m.get(dates[i - 1]) + inflow - m.get(dates[i]))
      }
      rowOf(k).lmDep = (dep / span) * 7
    }

    const list = [...rows.values()].map((r) => {
      // Until there's enough snapshot history, what we sell LM Wholesale stands in for what they sell on.
      const lmWeekly = r.lmDep ?? r.toLm / windowWeeks
      const weekly = r.sold / windowWeeks + lmWeekly
      const coming = incoming.filter((i) => i.format === r.format && (r.format !== 'keg' || i.size === r.size) && beerMatch(i.beer) === beerMatch(r.beer))
      // The forecast is for cubes and 50 L kegs.
      const forecast = fc?.has(r.beer) && (r.format === 'cube' || r.size === 50)
      const perDay = (d) => fc.perDay(r.beer, r.format, d)
      const useForecast = forecast && coverFrom === 'forecast'
      return {
        ...r,
        weekly,
        fcWeekly: forecast ? perDay(today) * 7 : null,
        coming,
        lmEstimated: r.lmDep == null && r.toLm > 0,
        useForecast,
        // Weeks of cover counting what's scheduled but not packed yet (in tank, booked), and on hand only.
        // Through any gap before a pack-off arrives (gaps flagged), to the final run-out.
        ...(() => { const c = coverThroughGaps(r.total, useForecast ? perDay : weekly, coming); return { cover: c?.weeks ?? null, gaps: c?.gaps ?? [] } })(),
        coverNow: useForecast ? weeksOfCover(r.total, perDay, []) : weeksOfCover(r.total, weekly, []),
      }
    }).filter((r) => r.total || r.weekly || r.coming.length)

    // Weeks of cover is for the core range only: a beer is core if any of its Unleashed codes is.
    const coreBeers = new Set(
      data.core?.size
        ? data.products.filter((p) => p.source === 'unleashed' && data.core.has(p.code.toLowerCase())).map((p) => p.beer)
        : CORE_FALLBACK
    )
    for (const r of list) r.core = coreBeers.has(r.beer)

    const transitRoutes = [...new Set(data.items.filter((it) => it.source === 'transit').map((it) => it.location))].join('\n')
    const beerNames = [...new Set(data.products.map((p) => p.beer))].sort()
    return { locations, list, unmapped, beerNames, historyDays, transitRoutes }
  }, [data, windowWeeks, incoming, fc, coverFrom])

  const lastRun = data?.runs?.[0]
  return (
    <div>
      <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem' }}>
        <h1 style={{ marginBottom: 0 }}>Stock on hand</h1>
        <div className="stock-print-title">
          Weekly stock meeting · {new Date().toLocaleDateString('en-AU', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}
          <span> · weeks of cover from {coverFrom === 'forecast' ? 'the sales forecast where entered, otherwise' : ''} sales over the last {windowWeeks} weeks · flagged under {target} weeks of cover</span>
        </div>
        <div className="stock-actions">
          <button className="secondary" onClick={() => window.print()} disabled={!view}>Generate handout</button>
          <button onClick={refresh} disabled={busy}>{busy ? 'Pulling stock and sales… (up to a minute)' : 'Refresh stock'}</button>
        </div>
      </div>
      <p className="stock-noprint" style={{ color: 'var(--ink2)', marginTop: 4 }}>
        Available stock from Unleashed and Liquid Mix, and sales from Unleashed (read-only). Last refresh: {when(lastRun?.finished_at ?? lastRun?.started_at)}
      </p>
      {msg && <p style={{ color: msg.bad ? '#b00020' : '#1b6e2e' }}>{msg.text}</p>}
      {error && <p style={{ color: '#b00020' }}>{error}</p>}
      {!view && !error && <p>Loading…</p>}

      {view && (
        <>
          <div className="stock-controls stock-noprint">
            <label>Sales rate over
              <select value={windowWeeks} onChange={(e) => setWindowWeeks(Number(e.target.value))}>
                {[4, 8, 13].map((w) => <option key={w} value={w}>last {w} weeks</option>)}
              </select>
            </label>
            <label>Weeks of cover from
              <select value={coverFrom} onChange={(e) => setCoverFrom(e.target.value)}>
                <option value="forecast">forecast (where entered)</option>
                <option value="sales">sales rate</option>
              </select>
            </label>
            <label>Flag under
              <strong>{target} weeks</strong> <span className="stock-muted">(stock goal, set on the Forecast page)</span>
            </label>
            <span className="stock-legend">
              <span className="stock-pill low">under {target} wks</span>
              <span className="stock-pill mid">{target} to {target + 2} wks</span>
              <span className="stock-pill ok">{target + 2}+ wks</span>
            </span>
          </div>

          <div className="stock-tables">
          {TABLES.map((f) => {
            const all = view.list.filter(f.match)
            const core = all.filter((r) => r.core).sort(byFixedOrder)
            const other = all.filter((r) => !r.core).sort(byFixedOrder)
            const rows = [...core, ...other]
            const locs = view.locations.filter((l) => rows.some((r) => r.at[l]))
            return (
              <section key={f.key} className={`stock-card stock-${f.key}`}>
                <h2>{f.title} {f.note && <span>{f.note}</span>}</h2>
                <div className="stock-scroll">
                  <table className="stock-table">
                    <thead>
                      <tr>
                        <th className="stock-beer">Beer</th>
                        {locs.map((l) => <th key={l} className={(l === 'transit' ? 'stock-transit' : '') + (PRINT_HIDE_LOC.test(locationLabel(l) ?? '') ? ' np' : '')} title={l === 'transit' ? view.transitRoutes : undefined}>{locationLabel(l)}</th>)}
                        <th className="stock-total">Total</th>
                        <th className="np">Sold / wk</th>
                        <th>Forecast / wk</th>
                        <th className="np">Packaging</th>
                        <th className="stock-cover-h">Weeks of cover<br /><span className="stock-muted" style={{ fontWeight: 400, fontSize: '0.75rem' }}>on hand</span></th>
                        <th className="stock-cover-h np">Weeks of cover<br /><span className="stock-muted" style={{ fontWeight: 400, fontSize: '0.75rem' }}>incl. scheduled</span></th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((r) => {
                        return [
                          r === other[0] && (
                            <tr key="other" className="stock-divider"><td colSpan={locs.length + 7}>Seasonal &amp; other</td></tr>
                          ),
                          <tr key={r.key} className={r.core ? '' : 'stock-other'}>
                            <td className="stock-beer"><button type="button" className="stock-graph-link" title="Show stock over time" onClick={() => setGraph(r)}><BeerDot name={r.beer} />{r.beer}</button>{f.sizes && <span className={`stock-size s${r.size}`}>{r.size} L</span>}</td>
                            {locs.map((l) => <td key={l} className={(r.at[l] < 0 ? 'stock-neg ' : '') + (l === 'transit' ? 'stock-transit' : '') + (PRINT_HIDE_LOC.test(locationLabel(l) ?? '') ? ' np' : '')}>{num(r.at[l])}</td>)}
                            <td className={'stock-total' + (r.total < 0 ? ' stock-neg' : '')}>{num(r.total) || '0'}</td>
                            <td className="np" title={r.lmEstimated ? 'LM Wholesale part estimated from our sales to them' : undefined}>
                              {r.weekly ? r.weekly.toFixed(r.weekly < 10 ? 1 : 0) : ''}{r.lmEstimated ? '*' : ''}
                            </td>
                            <td className={r.useForecast ? '' : 'stock-muted'}>{r.fcWeekly ? r.fcWeekly.toFixed(r.fcWeekly < 10 ? 1 : 0) : ''}</td>
                            <td className="stock-coming np">
                              {r.coming.slice(0, 2).map((i, n) => (
                                <div key={n}>+{i.qty.toLocaleString()} <span>{i.unentered
                                  ? `packed ${new Date(`${i.packedOn}T00:00:00`).toLocaleDateString('en-AU', { day: 'numeric', month: 'short' })}, not in Unleashed yet`
                                  : new Date(`${i.date}T00:00:00`).toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short' })}</span></div>
                              ))}
                              {r.coming.length > 2 && <div className="stock-muted">+{r.coming.length - 2} more</div>}
                            </td>
                            <td className="stock-cover">
                              {!r.core ? null : r.coverNow == null ? <span className="stock-muted">no sales</span> : <CoverBar weeks={r.coverNow} target={target} />}
                            </td>
                            <td className="stock-cover np">
                              {!r.core ? null : r.cover == null ? <span className="stock-muted">no sales</span> : <CoverBar weeks={r.cover} target={target} />}
                              {r.core && r.gaps?.length > 0 && (() => {
                                const g = r.gaps[0], f = (d) => new Date(`${d}T00:00:00`).toLocaleDateString('en-AU', { day: 'numeric', month: 'short' })
                                return <div className="stock-gap">Out {f(g.from)} to {f(g.to)}{r.gaps.length > 1 ? ` (+${r.gaps.length - 1} more)` : ''}</div>
                              })()}
                            </td>
                          </tr>,
                        ]
                      })}
                      {!rows.length && <tr><td colSpan={locs.length + 7} className="stock-muted">No {f.title.toLowerCase()} in stock.</td></tr>}
                    </tbody>
                  </table>
                </div>
              </section>
            )
          })}
          </div>

          <section className="stock-card stock-plan stock-noprint">
            <h2>Brew plan <span>next 3 months · stock + tanks + booked brews against forecast</span></h2>
            {plan ? <BrewPlanTable plan={plan} months={3} weeks={target} /> : <p className="stock-muted" style={{ padding: '0.5rem 0.9rem' }}>Loading…</p>}
          </section>
          {capacity && (
            <section className="stock-card stock-plan stock-noprint">
              <h2>Brewhouse capacity <span>brewing by month within the monthly limit</span></h2>
              <CapacityTable plan={capacity} />
            </section>
          )}

          <p className="stock-muted stock-noprint" style={{ fontSize: '0.8rem' }}>
            Forecast / wk = this month's forecast (Forecast page) as a weekly rate. {planNote(target)}
          </p>
          <p className="stock-muted stock-noprint" style={{ fontSize: '0.8rem' }}>
            Click a beer to see its stock over time. Weeks of cover is shown for the core range. Sold / wk = Unleashed sales to everyone except LM Wholesale, plus what leaves LM Wholesale.
            Weeks of cover counts packaging on the schedule from its day (canning counts are cubes, kegging counts are kegs).
            {view.historyDays < 14
              ? ` * LM Wholesale's part is estimated from what we sell them until there are 2 weeks of daily stock snapshots (${view.historyDays} day${view.historyDays === 1 ? '' : 's'} so far).`
              : ''}
            {' '}In transit = Unleashed warehouse transfers not yet completed (already taken out of the sending warehouse's available stock). Unleashed's Liquid Mix 3PL warehouse is left out so it isn't counted twice.
          </p>

          {graph && <Suspense fallback={null}><StockHistory row={graph} products={data.products} sales={data.sales} onClose={() => setGraph(null)} /></Suspense>}

          {view.unmapped.length > 0 && (
            <div className="stock-noprint" style={{ marginTop: '1rem' }}>
              <button className="secondary" onClick={() => setShowUnmapped((s) => !s)}>
                {showUnmapped ? 'Hide' : 'Show'} {view.unmapped.length} product{view.unmapped.length === 1 ? '' : 's'} not linked to a beer
              </button>
              {showUnmapped && <UnmappedList items={view.unmapped} beerNames={view.beerNames} onMapped={load} />}
            </div>
          )}
        </>
      )}
    </div>
  )
}

// Stock lines whose code isn't linked to a beer yet: pick the beer (or type a new one) to count them.
function UnmappedList({ items, beerNames, onMapped }) {
  const [err, setErr] = useState(null)
  const sorted = [...items].sort((a, b) => a.source.localeCompare(b.source) || a.code.localeCompare(b.code))
  return (
    <>
      {err && <p style={{ color: '#b00020' }}>{err}</p>}
      <table className="stock-table" style={{ marginTop: '0.5rem' }}>
        <thead><tr><th>Source</th><th>Code</th><th>Description</th><th>Available</th><th>Beer</th><th>Format</th><th></th></tr></thead>
        <tbody>
          {sorted.map((it) => <UnmappedRow key={it.source + it.location + it.code} it={it} beerNames={beerNames} onMapped={onMapped} onError={setErr} />)}
        </tbody>
      </table>
      <datalist id="stock-beers">{beerNames.map((b) => <option key={b} value={b} />)}</datalist>
    </>
  )
}

function UnmappedRow({ it, onMapped, onError }) {
  const [beer, setBeer] = useState('')
  const [format, setFormat] = useState(guessFormat(it) ?? 'cube')
  return (
    <tr>
      <td>{SOURCE_LABEL[it.source]}{it.source === 'unleashed' ? ` · ${it.location}` : ''}</td>
      <td>{it.code}</td>
      <td style={{ color: 'var(--ink2)' }}>{it.description}</td>
      <td>{num(it.available)}</td>
      <td><input list="stock-beers" value={beer} onChange={(e) => setBeer(e.target.value)} placeholder="Beer…" style={{ width: 150 }} /></td>
      <td>
        <select value={format} onChange={(e) => setFormat(e.target.value)}>
          <option value="cube">Cube</option>
          <option value="keg">Keg</option>
        </select>
      </td>
      <td>
        <button disabled={!beer.trim()} onClick={() => mapStockProduct({ beer: beer.trim(), format, source: it.source, code: it.code }).then(onMapped).catch((e) => onError(e.message))}>Link</button>
      </td>
    </tr>
  )
}
