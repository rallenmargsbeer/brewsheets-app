import { useEffect, useState } from 'react'
import { loadSplitInfo } from '../lib/splitBeer'
import { getBatch } from '../lib/api'
import { volumeChanges, litresBefore, blendOutShares } from '../lib/batchFigures'

const SECTION_ORDER = ['grist', 'water', 'kettle', 'whirlpool', 'fermenter']

// Brew-sheet quantities are stored in grams (ml for liquids, 1:1); convert to the Unleashed
// product's unit. Malt and hops with no unit set in Unleashed are Kg (their stock is held in
// Kg). EA products and anything else unknown can't be converted.
function unleashedUnit(ing) {
  const u = (ing?.base_unit ?? '').trim().toLowerCase()
  if (u) return u
  return /^(malt|hops?)$/i.test((ing?.unleashed_group ?? '').trim()) ? 'kg' : ''
}
function toUnleashed(grams, ing) {
  const u = unleashedUnit(ing)
  if (u === 'kg') return { qty: grams / 1000, unit: 'Kg' }
  if (u === 'g') return { qty: grams, unit: 'g' }
  if (u === 'ml') return { qty: grams, unit: 'ml' }
  if (u === 'l' || u === 'litre' || u === 'litres' || u === 'liter') return { qty: grams / 1000, unit: 'Litre' }
  return null
}

// Same display units as the brew sheet: kg for malt and hops, g for salts and other small additions.
// kg or g following the Unleashed product's unit; otherwise kg for malt and hops,
// g for salts and other small additions (same as the brew sheet).
const showQty = (grams, sections, unit) => {
  if (unit === 'ml') return `${fmt(grams, 1)} ml`
  if (['l', 'litre', 'litres', 'liter'].includes(unit)) return `${fmt(grams / 1000)} L`
  const kg = unit === 'kg' || (unit !== 'g' && sections.some((s) => ['grist', 'kettle', 'whirlpool'].includes(s)))
  return kg ? `${fmt(grams / 1000)} kg` : `${fmt(grams, 1)} g`
}

const pct = (f) => `${(f * 100).toFixed(1)}%`
const fmt = (n, dp = 3) => (n == null ? '—' : Number(n.toFixed(dp)).toLocaleString(undefined, { maximumFractionDigits: dp }))

// Everything that actually went into the beer, summed across all turns, so the
// Unleashed assembly can be built from real usage (substitutions and shortages included).
export default function IngredientsUsed({ batch, ingredients }) {
  const [copied, setCopied] = useState(false)
  // Beers split off this one (or this beer, split off another): the brew is shared by volume.
  // A split beer takes its share of the parent's brewhouse ingredients and of cellar additions
  // made before the split day; the parent keeps the rest. Additions from the split day on
  // belong to whichever beer they went into.
  const [split, setSplit] = useState(null)
  useEffect(() => {
    setSplit(null)
    loadSplitInfo(batch).then(setSplit).catch(() => {})
  }, [batch.id, batch.parent_batch_id])
  // Beer blended in from another batch brings its share of that batch's ingredients; beer
  // blended out to another batch takes a share of this one's (Cellar: Dump or blend in beer).
  const [blendsIn, setBlendsIn] = useState([])
  const inRows = volumeChanges(batch).filter((r) => r.kind === 'blend_in')
  const inKey = inRows.map((r) => r.id).join()
  useEffect(() => {
    setBlendsIn([])
    const fromBatches = inRows.filter((r) => r.from_batch_id)
    Promise.all(fromBatches.map(async (r) => {
      const src = await getBatch(r.from_batch_id)
      const T = litresBefore(src, r)
      return { row: r, src, tankL: T, share: T > 0 ? Math.min(1, Number(r.litres) / T) : 0 }
    })).then(setBlendsIn).catch(() => {})
  }, [batch.id, inKey])
  const fromStock = inRows.filter((r) => !r.from_batch_id && r.from_text)
  const outs = blendOutShares(batch)
  const byName = new Map(ingredients.map((i) => [i.name, i]))

  const totals = new Map()
  const add = (name, section, planned, actual, f) => {
    if (!(f > 0)) return
    const row = totals.get(name) ?? { name, sections: [], planned: 0, actual: 0 }
    if (!row.sections.includes(section)) row.sections.push(section)
    row.planned += (Number(planned) || 0) * f
    // The sheet starts each actual at the planned amount, so a blank actual means it was
    // cleared (none went in), not "as planned".
    row.actual += (Number(actual) || 0) * f
    totals.set(name, row)
  }
  // Share kept by the parent of something that went in on date d (brewhouse: before every split).
  const splitKept = (d) => split?.role === 'parent' ? 1 - split.splits.filter((k) => !d || String(k.split_date) > String(d)).reduce((a, k) => a + k.share, 0) : 1
  const blendKept = (d) => 1 - outs.filter((k) => !d || String(k.change_date) > String(d)).reduce((a, k) => a + k.share, 0)
  const kept = (d) => splitKept(d) * blendKept(d)
  const brewOf = (b, f) => {
    // One line per ingredient, even if it went in at more than one stage (e.g. kettle and dry hop).
    for (const run of b.brew_runs ?? []) for (const it of run.brew_run_ingredients ?? []) add(it.item_name, it.section, it.planned_qty, it.actual_qty, f)
  }
  if (split?.role === 'child') {
    const { parent, me } = split
    brewOf(parent, me.share)
    for (const a of parent.tank_additions ?? []) if (a.added_on && String(a.added_on) < String(me.split_date)) add(a.item_name, 'fermenter', a.planned_qty, a.actual_qty, me.share)
  }
  for (const { row, src, share } of blendsIn) {
    brewOf(src, share)
    for (const a of src.tank_additions ?? []) if (a.added_on && String(a.added_on) < String(row.change_date)) add(a.item_name, 'fermenter', a.planned_qty, a.actual_qty, share)
  }
  brewOf(batch, kept(null))
  // Dry hops and other additions made in the cellar (only once actually added).
  for (const a of batch.tank_additions ?? []) if (a.added_on) add(a.item_name, 'fermenter', a.planned_qty, a.actual_qty, kept(a.added_on))
  const rows = [...totals.values()]
    .map((r) => {
      const ing = byName.get(r.name)
      return { ...r, code: ing?.unleashed_code ?? null, unleashed: toUnleashed(r.actual, ing), baseUnit: ing?.base_unit ?? null, unit: unleashedUnit(ing) }
    })
    .sort((a, b) => SECTION_ORDER.indexOf(a.sections[0]) - SECTION_ORDER.indexOf(b.sections[0]) || a.name.localeCompare(b.name))

  async function copy() {
    // Plain numbers (no thousands separators) so they paste cleanly. A line whose unit can't be
    // worked out gets no quantity rather than a gram figure that could be read as Kg or EA.
    const lines = (rows.map((r) => [r.code ?? '', r.name, r.unleashed ? String(+r.unleashed.qty.toFixed(3)) : '', r.unleashed?.unit ?? `CHECK UNIT (${fmt(r.actual, 1)} g on the brew sheet)`].join('\t')))
    for (const r of fromStock) lines.push(['', r.from_text, '', 'ADD PRODUCT (blended in)'].join('\t'))
    try {
      await navigator.clipboard.writeText(['Code\tIngredient\tQty\tUnit', ...lines].join('\n'))
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      setCopied(false)
    }
  }

  return (
    <div style={{ marginBottom: '2rem' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
        <h2 style={{ margin: 0 }}>Ingredients used</h2>
        {rows.length > 0 && (
          <button className="secondary" onClick={copy}>{copied ? '✓ Copied' : 'Copy for Unleashed'}</button>
        )}
      </div>
      <p style={{ color: 'var(--ink2)', marginTop: '0.25rem' }}>
        Actual amounts from every turn on the brew sheet, totalled per ingredient. Use these to build the assembly in Unleashed.
      </p>
      {split?.role === 'child' && (
        <p>
          <strong>Split off #{split.parent.batch_number} {split.parent.beer_style}:</strong> {Number(split.me.split_l).toLocaleString()} L of {Math.round(split.me.tankL).toLocaleString()} L on {split.me.split_date}.
          Includes {pct(split.me.share)} of #{split.parent.batch_number}'s brew ingredients and of its cellar additions made before that day, plus this beer's own additions.
        </p>
      )}
      {split?.role === 'parent' && (
        <p>
          <strong>Shared with split beers:</strong>{' '}
          {split.splits.map((k) => `#${k.batch_number} ${k.beer_style} took ${pct(k.share)} (${Number(k.split_l).toLocaleString()} L on ${k.split_date})`).join('; ')}.
          The amounts below are this beer's share only.
        </p>
      )}
      {blendsIn.map(({ row, src, share, tankL }) => (
        <p key={row.id}>
          <strong>Blended in from #{src.batch_number} {src.beer_style}:</strong> {Number(row.litres).toLocaleString()} L{tankL ? ` of ${Math.round(tankL).toLocaleString()} L` : ''} on {row.change_date}.
          Includes {pct(share)} of #{src.batch_number}'s brew ingredients and of its cellar additions made before that day.
        </p>
      ))}
      {outs.length > 0 && (
        <p>
          <strong>Blended into other beers:</strong>{' '}
          {outs.map((k) => `${Number(k.litres).toLocaleString()} L on ${k.change_date} took ${pct(k.share)}`).join('; ')}.
          The amounts below are this beer's share only.
        </p>
      )}
      {fromStock.length > 0 && (
        <p>
          <strong>Also blended in:</strong> {fromStock.map((r) => `${r.from_text} (${Number(r.litres).toLocaleString()} L on ${r.change_date})`).join('; ')}.
          Add {fromStock.length === 1 ? 'it' : 'them'} to the assembly in Unleashed as a product used.
        </p>
      )}
      {rows.length === 0 ? (
        <p style={{ color: 'var(--ink2)' }}>No brew-sheet ingredients recorded for this batch.</p>
      ) : (
        <div style={{ overflowX: 'auto' }}>
          <table>
            <thead>
              <tr>
                <th>Ingredient</th>
                <th style={{ textAlign: 'right' }}>Actual</th>
                <th style={{ textAlign: 'right' }}>Unleashed qty</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const changed = Math.abs(r.actual - r.planned) > 0.5
                return (
                  <tr key={r.name}>
                    <td>
                      {r.name}
                      {!r.code && <span style={{ color: 'crimson', fontSize: '0.8rem' }}> · not in Unleashed</span>}
                    </td>
                    <td style={{ textAlign: 'right', fontWeight: changed ? 700 : 400, color: changed ? '#d9561f' : undefined }} title={changed ? `Planned ${showQty(r.planned, r.sections, r.unit)}` : undefined}>
                      {showQty(r.actual, r.sections, r.unit)}
                    </td>
                    <td style={{ textAlign: 'right' }}>
                      {r.unleashed ? (
                        <strong>{fmt(r.unleashed.qty)} {r.unleashed.unit}</strong>
                      ) : (
                        <span style={{ color: '#d9561f' }}>check unit ({r.baseUnit ?? 'none'})</span>
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
