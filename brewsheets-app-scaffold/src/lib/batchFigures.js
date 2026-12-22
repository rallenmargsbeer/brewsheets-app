// Batch figures worked out from what's recorded elsewhere (Brew Day, Fermentation, Cellar,
// Packaging), so Batch Details never needs typing into.
import { abvTracker } from '../components/FermentationSection.jsx'
import { blendGravity, gravityAfter } from './dilution'
import { tinsethIbu, moreySrm, byName } from './beerCalcs'

const n = (v) => (v == null || v === '' ? null : Number(v))

// Actual OG: an admin's override if set, else the turns' KO gravities blended by knockout
// volume, then diluted by any water added on the last turn.
export function actualOg(batch) {
  if (n(batch.og_override) != null) return n(batch.og_override)
  const turns = (batch.brew_runs ?? []).filter((r) => n(r.whirlpool_gravity) != null)
  if (!turns.length) return null
  const weighted = turns.every((r) => n(r.ko_flowmeter_l) > 0)
  if (!weighted) return turns.reduce((a, r) => a + n(r.whirlpool_gravity), 0) / turns.length
  const blend = blendGravity(turns.map((r) => ({ volumeL: n(r.ko_flowmeter_l), plato: n(r.whirlpool_gravity) })))
  return gravityAfter(blend.volumeL, blend.plato, dilutionWater(batch))
}

export const dilutionWater = (batch) => (batch.brew_runs ?? []).reduce((a, r) => a + (n(r.correction_l) ?? 0), 0)

// Actual FG: the latest fermentation reading with a gravity.
export function actualFg(batch) {
  const r = [...(batch.fermentation_readings ?? [])]
    .filter((x) => n(x.gravity_plato) != null)
    .sort((a, b) => (a.reading_date ?? '').localeCompare(b.reading_date ?? '') || (a.created_at ?? '').localeCompare(b.created_at ?? ''))
    .pop()
  return r ? { plato: n(r.gravity_plato), date: r.reading_date } : null
}

// RTD blend ABV: alcohol from ingredients with an alcohol % (ethanol at 96%), over the blend volume.
export function blendAbv(batch) {
  const vol = n(batch.fv_to_bbt_l) ?? n(batch.brewhouse_yield_l) ?? n(batch.target_volume_l)
  const items = batch.batch_blend_items ?? []
  if (!vol || !items.length) return null
  const alc = items.reduce((a, i) => a + (n(i.actual_qty) ?? n(i.planned_qty) ?? 0) * ((n(i.abv_pct) ?? 0) / 100), 0)
  return (alc / vol) * 100
}

// Excise: the beer's ABV has to be within 0.2% of its target ABV.
export const ABV_TOLERANCE = 0.2
// Checked on the ABV as shown (2 decimals), so 2.90% against a 3.1% target is in range.
export const withinExcise = (abv, target) => Math.abs(Math.round(abv * 100) / 100 - Number(target)) <= ABV_TOLERANCE + 1e-9
export function abvCheck(batch) {
  const og = actualOg(batch)
  const fg = actualFg(batch)
  const target = n(batch.recipes?.target_abv) ?? n(batch.target_abv)
  const ownAbv = batch.recipes?.is_rtd ? blendAbv(batch) : og != null && fg ? abvTracker(og, fg.plato) : null
  // Beer blended in from another batch or from kegs mixes its ABV in by volume.
  const ins = volumeChanges(batch).filter((r) => r.kind === 'blend_in' && n(r.abv_pct) != null)
  const totalL = beerLitres(batch)
  const inL = ins.reduce((a, r) => a + n(r.litres), 0)
  const rawAbv = ownAbv != null && ins.length && totalL > inL
    ? (ownAbv * (totalL - inL) + ins.reduce((a, r) => a + n(r.litres) * n(r.abv_pct), 0)) / totalL
    : ownAbv
  // Once DAW is confirmed in the BBT, the beer's ABV is diluted by it.
  const beerL = totalL, dawL = n(batch.daw_added_l)
  const abv = rawAbv != null && beerL > 0 && dawL > 0 && batch.fv_to_bbt_l != null ? (rawAbv * beerL) / (beerL + dawL) : rawAbv
  const blendedL = ins.length ? inL : 0
  if (abv == null || target == null) return { abv, rawAbv, ownAbv, blendedL, dawL, target, ok: null }
  const diff = Math.round(abv * 100) / 100 - target
  return { abv, rawAbv, ownAbv, blendedL, dawL, target, diff, ok: withinExcise(abv, target) }
}

// Dumps and blends (batch_volume_changes). vol_in: this batch's own rows (dumped, or beer blended
// into it). vol_out: beer taken from this batch and blended into another, shown here as 'blend_out'.
// stage 'fv' = before filtering (FV to BBT litres already allow for it), 'bt' = in the brite tank.
export function volumeChanges(batch) {
  const own = (batch?.vol_in ?? []).map((r) => ({ ...r, here: r.stage }))
  const out = (batch?.vol_out ?? []).map((r) => ({ ...r, kind: 'blend_out', here: r.from_stage ?? 'fv' }))
  return [...own, ...out].sort((a, b) => String(a.change_date).localeCompare(String(b.change_date)) || String(a.created_at).localeCompare(String(b.created_at)))
}
const netL = (rows) => rows.reduce((a, r) => a + (r.kind === 'blend_in' ? 1 : -1) * (Number(r.litres) || 0), 0)
// Net litres from dumps and blends at a stage ('fv' or 'bt').
export const volumeNet = (batch, stage) => netL(volumeChanges(batch).filter((r) => r.here === stage))
// Beer in the batch now, before any DAW: in the BBT, FV to BBT plus brite tank changes; in the FV,
// knockout (or the yield / target volume) plus FV changes.
export function beerLitres(batch) {
  if (batch?.fv_to_bbt_l != null) return Number(batch.fv_to_bbt_l) + volumeNet(batch, 'bt')
  const start = koLitres(batch) || n(batch?.target_volume_l) || 0
  return start ? Math.max(0, start + volumeNet(batch, 'fv')) : null
}

// DAW (de-aerated water) dilutes down to the top of the excise range: target + 0.2%.
// Beer in the brite tank: what came over from the FV plus any DAW confirmed on Packaging.
export const bbtLitres = (batch) => (batch?.fv_to_bbt_l == null ? null : Number(batch.fv_to_bbt_l) + volumeNet(batch, 'bt') + (Number(batch.daw_added_l) || 0))

export const dawAim = (target) => Number(target) + ABV_TOLERANCE
export function dawLitres(beerL, abv, target) {
  const aim = dawAim(target)
  if (!(beerL > 0) || abv == null || !(target > 0) || abv <= aim) return 0
  return beerL * (abv / aim - 1)
}

// Knockout volume (plus any dilution water): the most beer the FV can hold, for a DAW estimate.
export const koLitres = (batch) => {
  const ko = (batch.brew_runs ?? []).reduce((a, r) => a + (n(r.ko_flowmeter_l) ?? 0), 0)
  return ko ? ko + dilutionWater(batch) : n(batch.brewhouse_yield_l)
}

export function batchFigures(batch, sessions = []) {
  const og = actualOg(batch)
  const fg = actualFg(batch)
  const recipe = batch.recipes ?? {}
  const turns = batch.brew_runs ?? []
  const koVol = turns.reduce((a, r) => a + (n(r.ko_flowmeter_l) ?? 0), 0)
  const packed = sessions.reduce(
    (t, s) => ({ cubes: t.cubes + (n(s.cubes) ?? 0), kegs_50: t.kegs_50 + (n(s.kegs_50) ?? 0), kegs_30: t.kegs_30 + (n(s.kegs_30) ?? 0), kegs_20: t.kegs_20 + (n(s.kegs_20) ?? 0) }),
    { cubes: 0, kegs_50: 0, kegs_30: 0, kegs_20: 0 }
  )
  const dates = sessions.map((s) => s.package_date).filter(Boolean).sort()
  return {
    og,
    fg,
    abv: og != null && fg ? abvTracker(og, fg.plato) : null,
    targetOg: n(recipe.target_og),
    targetFg: n(recipe.target_fg),
    targetAbv: n(recipe.target_abv),
    yieldL: koVol ? koVol + dilutionWater(batch) : null,
    dilutionL: dilutionWater(batch) || null,
    turnsDone: turns.filter((r) => r.knockout_confirmed_at).length,
    packed,
    packedLitres: packed.cubes * 6 + packed.kegs_50 * 50 + packed.kegs_30 * 30 + packed.kegs_20 * 20,
    packFrom: dates[0] ?? null,
    packTo: dates[dates.length - 1] ?? null,
  }
}

// Estimated IBU and SRM for the batch from what actually went in on Brew Day. IBU is worked
// out per turn (its own hops, KO gravity and volume), blended by volume and thinned by
// dilution water; SRM uses all turns' grist over the final volume.
export function batchIbuSrm(batch, ingredients) {
  const alpha = byName(ingredients, 'alpha_acid_pct')
  const colour = byName(ingredients, 'color_lovibond')
  const turns = batch.brew_runs ?? []
  const qty = (i) => n(i.actual_qty) ?? n(i.planned_qty) ?? 0
  let ibuVol = 0, ibuSum = 0
  for (const r of turns) {
    const items = r.brew_run_ingredients ?? []
    const hops = items
      .filter((i) => i.section === 'kettle' || i.section === 'whirlpool')
      .map((i) => ({ grams: qty(i), alphaPct: alpha.get(i.item_name), minutes: i.time_min }))
    const ibu = tinsethIbu(hops, n(r.whirlpool_gravity) ?? r.postboil_gravity, n(r.ko_flowmeter_l) ?? n(r.postboil_volume_l))
    const vol = n(r.ko_flowmeter_l) ?? n(r.postboil_volume_l)
    if (ibu != null && vol) { ibuSum += ibu * vol; ibuVol += vol }
  }
  const water = dilutionWater(batch)
  const ibu = ibuVol ? (ibuSum / ibuVol) * (ibuVol / (ibuVol + water)) : null
  const koVol = turns.reduce((a, r) => a + (n(r.ko_flowmeter_l) ?? 0), 0)
  const finalVol = koVol ? koVol + water : n(batch.target_volume_l)
  const malts = turns.flatMap((r) => (r.brew_run_ingredients ?? []).filter((i) => i.section === 'grist').map((i) => ({ grams: qty(i), lovibond: colour.get(i.item_name) })))
  return { ibu, srm: moreySrm(malts, finalVol) }
}

// Litres in the batch a blend was taken from, just before it was taken: its FV (knockout) or BBT
// (FV to BBT) volume plus its other dumps and blends at that stage before this one.
export function litresBefore(src, row) {
  const stage = row.from_stage ?? 'fv'
  const earlier = volumeChanges(src).filter((r) => r.here === stage && r.id !== row.id &&
    (String(r.change_date) < String(row.change_date) || (String(r.change_date) === String(row.change_date) && String(r.created_at) < String(row.created_at))))
  const base = stage === 'bt' ? n(src.fv_to_bbt_l) : (koLitres(src) || n(src.target_volume_l))
  return base ? base + netL(earlier) : null
}

// Share of a batch's brew (and of cellar additions made before the blend) that went with each
// blend into another batch: litres taken ÷ litres in the tank then, of what the batch still had.
export function blendOutShares(batch) {
  let left = 1
  return volumeChanges(batch).filter((r) => r.kind === 'blend_out').map((r) => {
    const T = litresBefore(batch, r)
    const share = T > 0 ? left * Math.min(1, Number(r.litres) / T) : 0
    left -= share
    return { ...r, tankL: T, share }
  })
}
