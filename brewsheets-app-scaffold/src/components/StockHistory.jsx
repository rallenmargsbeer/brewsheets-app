import { useEffect, useMemo, useState } from 'react'
import { ComposedChart, Area, Bar, Line, XAxis, YAxis, Tooltip, Legend, CartesianGrid, ResponsiveContainer } from 'recharts'
import { supabase } from '../supabaseClient'
import { productFinder, kegSize, mirrorsLm, SOURCE_LABEL } from '../lib/stock'

// Stock of one beer and format over time, from the daily stock snapshots (stock_history, one per
// refresh day) by location, with Unleashed sales per day underneath.
const COLOURS = ['#2f6db5', '#d9561f', '#1b8a5a', '#8a4fbf', '#b58a00', '#c0392b', '#4a90a4', '#7a7a7a']
const locLabel = (source, location) => (source === 'unleashed' ? location.replace(/ MRBC Brewery$/, '') : SOURCE_LABEL[source] ?? source)
const short = (d) => new Date(`${d}T00:00:00`).toLocaleDateString('en-AU', { day: 'numeric', month: 'short' })

async function fetchAll(build) {
  const out = []
  for (let from = 0; ; from += 1000) {
    const { data, error } = await build().range(from, from + 999)
    if (error) throw error
    out.push(...data)
    if (data.length < 1000) return out
  }
}

export default function StockHistory({ row, products, sales, onClose }) {
  const [hist, setHist] = useState(null)
  const [error, setError] = useState(null)
  const [days, setDays] = useState(90)

  useEffect(() => {
    const since = new Date(Date.now() - 365 * 86400000).toISOString().slice(0, 10)
    fetchAll(() => supabase.from('stock_history').select('snap_date, source, location, code, alt_code, available').gte('snap_date', since).order('snap_date'))
      .then(setHist).catch((e) => setError(e.message))
  }, [])
  useEffect(() => {
    const esc = (e) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', esc)
    return () => window.removeEventListener('keydown', esc)
  }, [onClose])

  const chart = useMemo(() => {
    if (!hist) return null
    const find = productFinder(products)
    const mine = (source, code, alt) => {
      const p = find(source, code, alt)
      if (!p || p.beer !== row.beer || p.format !== row.format) return false
      return row.format !== 'keg' || kegSize(code) === row.size
    }
    const from = new Date(Date.now() - days * 86400000).toISOString().slice(0, 10)
    const byDate = new Map()
    const locs = new Set()
    for (const h of hist) {
      if (h.snap_date < from || mirrorsLm(h) || !mine(h.source, h.code, h.alt_code)) continue
      const loc = locLabel(h.source, h.location)
      locs.add(loc)
      const d = byDate.get(h.snap_date) ?? { date: h.snap_date, total: 0, sold: 0 }
      d[loc] = (d[loc] ?? 0) + Number(h.available)
      d.total += Number(h.available)
      byDate.set(h.snap_date, d)
    }
    for (const s of sales ?? []) {
      if (s.sale_date < from || !mine('unleashed', s.code)) continue
      const d = byDate.get(s.sale_date) ?? { date: s.sale_date, total: null, sold: 0 }
      d.sold += Number(s.qty)
      byDate.set(s.sale_date, d)
    }
    const points = [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date))
    const sold = points.reduce((a, p) => a + p.sold, 0)
    return { points, locs: [...locs].sort(), sold }
  }, [hist, products, sales, row, days])

  const unit = row.format === 'cube' ? 'cubes' : `${row.size} L kegs`
  return (
    <div className="stock-modal" onClick={onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)', zIndex: 50, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 12 }}>
      <div onClick={(e) => e.stopPropagation()} style={{ background: 'var(--surface, #fff)', borderRadius: 8, padding: '1rem', width: 'min(960px, 100%)', maxHeight: '95vh', overflow: 'auto' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
          <h2 style={{ margin: 0 }}>{row.beer} · {unit}</h2>
          <span style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
            <select value={days} onChange={(e) => setDays(Number(e.target.value))}>
              {[30, 90, 180, 365].map((d) => <option key={d} value={d}>last {d} days</option>)}
            </select>
            <button className="secondary" onClick={onClose}>Close</button>
          </span>
        </div>
        {error && <p style={{ color: '#b00020' }}>{error}</p>}
        {!chart && !error && <p>Loading…</p>}
        {chart && (chart.points.length === 0
          ? <p className="stock-muted">No stock history for this product yet.</p>
          : (
            <>
              <div style={{ width: '100%', height: 380, marginTop: '0.75rem' }}>
                <ResponsiveContainer>
                  <ComposedChart data={chart.points} margin={{ top: 5, right: 10, left: 0, bottom: 5 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e5e5e5" />
                    <XAxis dataKey="date" tickFormatter={short} minTickGap={24} />
                    <YAxis yAxisId="stock" allowDecimals={false} />
                    <YAxis yAxisId="sold" orientation="right" allowDecimals={false} />
                    <Tooltip labelFormatter={(d) => new Date(`${d}T00:00:00`).toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short' })} formatter={(v) => (v == null ? '' : Math.round(v).toLocaleString())} />
                    <Legend />
                    {chart.locs.map((l, i) => (
                      <Area key={l} yAxisId="stock" type="stepAfter" dataKey={l} stackId="s" stroke={COLOURS[i % COLOURS.length]} fill={COLOURS[i % COLOURS.length]} fillOpacity={0.25} connectNulls />
                    ))}
                    <Line yAxisId="stock" type="stepAfter" dataKey="total" name="Total" stroke="#222" strokeWidth={2} dot={false} connectNulls />
                    <Bar yAxisId="sold" dataKey="sold" name="Sold (Unleashed)" fill="#bbb" fillOpacity={0.6} barSize={4} />
                  </ComposedChart>
                </ResponsiveContainer>
              </div>
              <p className="stock-muted" style={{ fontSize: '0.8rem', marginBottom: 0 }}>
                Available stock by location (left axis) from each day's stock refresh, stacked; the black line is the total.
                Grey bars are Unleashed sales per day (right axis), {Math.round(chart.sold).toLocaleString()} {unit} in this period.
                A rise is a pack-off going in; a drop is a sale, transfer or adjustment.
              </p>
            </>
          ))}
      </div>
    </div>
  )
}
