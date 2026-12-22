import { useState, useEffect, useRef, createContext, useContext } from 'react'
import { useParams, useNavigate, useSearchParams, Link } from 'react-router-dom'
import { tankLabel, statusLabel } from '../lib/tanks'
import FermentationSection from '../components/FermentationSection.jsx'
import IngredientPicker from '../components/IngredientPicker.jsx'
import IngredientsUsed from '../components/IngredientsUsed.jsx'
import { getParent, listSplits } from '../lib/splitBeer'
import SplitTurnDialog from '../components/SplitTurnDialog.jsx'
import {
  getBatch,
  upsertBatch,
  batchNumberTaken,
  listRepitchSources,
  listYeastBank,
  takeFromYeastBank,
  undoRepitch,
  yeastName,
  yeastGen,
  MAX_YEAST_GEN,
  deleteBatch,
  listTanks,
  listIngredients,
  upsertBrewRun,
  snapshotBrewRunIngredients,
  rescaleFermenterLines,
  consolidateFermenterLines,
  saveTankAddition,
  updateBrewRunIngredient,
  listPackagingSessions,
  addBrewRunIngredient,
  deleteBrewRunIngredient,
} from '../lib/api'
import { batchFigures, actualOg, batchIbuSrm, abvCheck, bbtLitres, volumeChanges, volumeNet } from '../lib/batchFigures'
import { VolumeChangeList } from '../components/VolumeChanges.jsx'
import { useAuth } from '../auth.jsx'
import AbvFlag from '../components/AbvFlag.jsx'
import BlendSheet from '../components/BlendSheet.jsx'
import { blendGravity, waterForGravity, gravityAfter } from '../lib/dilution'
import { useBuffer, lacticMl, remainingTurnsPh } from '../lib/acid'
import { batchEfficiency } from '../lib/brewhouseEff'
import { tinsethIbu, toSg } from '../lib/beerCalcs'
import BeerDot from '../components/BeerDot.jsx'
import { raiseAdminAlert } from '../components/AdminAlertsBanner.jsx'

function toLocalInput(iso) {
  if (!iso) return ''
  const d = new Date(iso)
  const pad = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(
    d.getHours()
  )}:${pad(d.getMinutes())}`
}
function fromLocalInput(str) {
  return str ? new Date(str).toISOString() : null
}
function blankToNull(obj) {
  const out = { ...obj }
  for (const k of Object.keys(out)) if (out[k] === '') out[k] = null
  return out
}

// One tank (100HL) can hold up to 4 turns total for a batch — this is the cap
// "+ Add another turn" below stops at (matches MAX_TURNS_PER_TANK in
// AddBrewPage.jsx, which now also offers all 4 turns from the wizard itself).
const MAX_TURNS_PER_TANK = 4

// Fixed total water (strike + sparge combined) per turn size — a brewhouse constant tied to
// equipment losses, not something that depends on the recipe. Ryan supplied these directly;
// update here if the brewhouse's water balance changes or a new turn size is added.
const TOTAL_WATER_L = { 1000: 1360, 1500: 2040, 2500: 3400 }
// High-gravity turns mash this much hotter than the recipe (strike and mash steps, not mash out).
const HG_MASH_UP = 2

// Metric-to-imperial constants — these two calculators (Mash Efficiency, IBU) are built on
// brewing-industry formulas that are conventionally expressed in lb/gallon; the app itself
// stays metric everywhere else, so the conversion only happens inside the math below and is
// never shown to Ryan.
const KG_TO_LB = 2.20462
const L_TO_GAL = 0.264172

// Mash/kettle efficiency (Brewer's Friend convention): what fraction of the grain bill's
// potential extract actually made it into the kettle, judged from pre-boil gravity/volume.
// potentialPpgByName maps a grist item's name (as typed on the recipe) to the Potential PPG
// entered for it on the Ingredients page — only items with a match contribute; if none of a
// turn's grist items have a Potential PPG on file, this returns null (shown as "—") rather
// than a misleadingly partial number.
function calcMashEfficiency(gristItems, potentialPpgByName, preboilGravity, preboilVolumeL) {
  if (preboilGravity == null || preboilGravity === '' || !preboilVolumeL) return null
  let potentialPoints = 0
  let matchedAny = false
  for (const item of gristItems) {
    const kg = (item.actual_qty ?? item.planned_qty ?? 0) / 1000
    const ppg = potentialPpgByName.get(item.item_name)
    if (kg > 0 && ppg != null) {
      potentialPoints += kg * KG_TO_LB * ppg
      matchedAny = true
    }
  }
  if (!matchedAny || potentialPoints === 0) return null
  // Pre-boil gravity is entered in °P; the points formula needs SG.
  const actualPoints = 1000 * (toSg(preboilGravity) - 1) * (Number(preboilVolumeL) * L_TO_GAL)
  return (actualPoints / potentialPoints) * 100
}

// Tinseth IBU for one turn's kettle + whirlpool hops (brew_run_ingredients rows); alpha acid
// comes from the Ingredients page by name, so rows without one (whirlfloc etc.) are skipped.
// Whirlpool hops use their stand time, which gives them lower utilisation.
function calcIBU(hopItems, alphaAcidByName, boilGravity, batchVolumeL) {
  return tinsethIbu(
    hopItems.map((i) => ({ grams: i.actual_qty ?? i.planned_qty, alphaPct: alphaAcidByName.get(i.item_name), minutes: i.time_min })),
    boilGravity,
    Number(batchVolumeL)
  )
}

// The 4 gated brew-day stages, in order. Each one's confirmedField is a
// brew_runs timestamp column — set it and the stage locks (read-only) and the
// next stage unlocks; null it out again ("Reopen") and it's editable again.
// Unlike the old version, this is metadata only — every stage now has its own
// hand-written block below (targets, time buttons, ingredient tables differ
// too much per stage for one generic field-list renderer to cover cleanly).
const STAGES = [
  { key: 'mash', confirmedField: 'mash_confirmed_at', label: 'Mash' },
  { key: 'lauter', confirmedField: 'lauter_confirmed_at', label: 'Lauter / Vorlauf' },
  { key: 'boil', confirmedField: 'boil_confirmed_at', label: 'Boil' },
  { key: 'knockout', confirmedField: 'knockout_confirmed_at', label: 'Knockout' },
]

function seedForm(batchId, runNumber, run) {
  return {
    run_number: runNumber,
    batch_id: batchId,
    ...run,
  }
}

// Small read-only "aim for X" display, pulled straight from the recipe —
// never editable here, the recipe screen is where targets get set.
function TargetValue({ label, value, unit }) {
  return (
    <div>
      <div style={{ fontSize: '0.75rem', color: '#888' }}>{label}</div>
      <div style={{ fontWeight: 600 }}>
        {value != null && value !== '' ? `${value}${unit ? ' ' + unit : ''}` : '—'}
      </div>
    </div>
  )
}

// Replaces the old "type a timestamp" datetime-local inputs. Unset: a single
// tap stamps now() (and, when this button is paired with an end field via
// autoFillKey/durationMin, pre-fills that end field off the recipe's stage
// duration too). Set: shows the formatted time — click it to reveal a normal
// datetime-local input for a correction. Every press/edit saves immediately
// (a single-field partial update through upsertBrewRun, which routes to a
// real .update() so it's safe even mid-brew) rather than waiting for
// "Confirm & Continue", so a dropped connection never loses the stamp — and
// it stays editable even after its stage is confirmed/locked, since a brewer
// may need to correct a time after the fact.
function TimeButton({ runId, fieldKey, label, value, onSaved, autoFillKey, durationMin }) {
  const [editing, setEditing] = useState(false)
  const [saving, setSaving] = useState(false)

  async function stamp() {
    setSaving(true)
    try {
      const nowIso = new Date().toISOString()
      const payload = { id: runId, [fieldKey]: nowIso }
      if (autoFillKey && durationMin != null) {
        payload[autoFillKey] = new Date(Date.now() + durationMin * 60000).toISOString()
      }
      onSaved(await upsertBrewRun(payload))
    } finally {
      setSaving(false)
    }
  }

  async function saveEdited(localValue) {
    setSaving(true)
    try {
      onSaved(await upsertBrewRun({ id: runId, [fieldKey]: fromLocalInput(localValue) }))
    } finally {
      setSaving(false)
      setEditing(false)
    }
  }

  const display = value
    ? new Date(value).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
    : null

  return (
    <label style={{ display: 'inline-block', marginRight: '0.75rem', marginBottom: '0.5rem' }}>
      <div style={{ fontSize: '0.8rem', color: '#555' }}>{label}</div>
      {editing ? (
        <input
          type="datetime-local"
          defaultValue={toLocalInput(value)}
          autoFocus
          onBlur={(e) => saveEdited(e.target.value)}
          style={{ width: 190 }}
        />
      ) : value ? (
        <button className="secondary" onClick={() => setEditing(true)} disabled={saving}>
          {display}
        </button>
      ) : (
        <button onClick={stamp} disabled={saving || !runId}>
          {saving ? '…' : 'Tap to stamp'}
        </button>
      )}
    </label>
  )
}

// Sparge water is added periodically through the lauter rather than in one go, so this is a
// simple "top up a running total" control rather than a plain editable number — type an
// amount, hit Add, and it's added to whatever's already been recorded (never overwrites it).
// Saves immediately via upsertBrewRun, same pattern as TimeButton.
function AddSpargeControl({ runId, addedSoFar, onSaved }) {
  const [amount, setAmount] = useState('')
  const [saving, setSaving] = useState(false)

  async function add() {
    const value = Number(amount)
    if (!value) return
    setSaving(true)
    try {
      const saved = await upsertBrewRun({ id: runId, sparge_added_l: (addedSoFar || 0) + value })
      setAmount('')
      onSaved(saved)
    } finally {
      setSaving(false)
    }
  }

  return (
    <label style={{ display: 'inline-block', marginRight: '0.75rem', marginBottom: '0.5rem' }}>
      <div style={{ fontSize: '0.8rem', color: '#555' }}>Add Sparge (L)</div>
      <div style={{ display: 'flex', gap: '0.25rem' }}>
        <input
          type="number"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          style={{ width: 80 }}
          disabled={saving}
        />
        <button onClick={add} disabled={saving || !amount}>
          {saving ? '…' : 'Add'}
        </button>
      </div>
      {addedSoFar > 0 && (
        <div style={{ fontSize: '0.75rem', color: '#666', marginTop: '0.15rem' }}>{addedSoFar}L added so far</div>
      )}
    </label>
  )
}

// Formats an absolute gram amount from brew_run_ingredients (planned_qty/actual_qty).
function formatQty(qty) {
  if (qty == null) return '—'
  return qty >= 1000 ? `${(qty / 1000).toFixed(2)} kg` : `${qty.toFixed(1)} g`
}

// The per-turn planned/actual ingredient list a brewer actually works from.
// planned_qty is a fixed snapshot from the recipe (never edited here); name
// and actual_qty are editable on the fly for a substitution or a shortage.
// Always editable regardless of whether the stage it's shown under is
// confirmed/locked — ingredient edits are deliberately decoupled from stage
// gating. Saves trigger a full page refresh (onSaved) rather than local
// state patching, same as everywhere else on this page.
// Every brew sheet can have lines added and removed. Batches without a recipe (e.g. a split
// brew) show an add row in every section; recipe batches keep it behind "+ Add ingredient".
// Provided by TurnStepper.
const CustomSheet = createContext(null)

// "+ Add" row for a custom sheet: ingredient, amount (kg or g) and minutes for kettle hops.
function AddLine({ runId, section, stage, ingredients, onSaved, count }) {
  const [name, setName] = useState('')
  const [qty, setQty] = useState('')
  const [min, setMin] = useState('')
  const [busy, setBusy] = useState(false)
  const kg = usesKg(section)
  async function add() {
    setBusy(true)
    try {
      const g = Number(qty) * (kg ? 1000 : 1)
      await addBrewRunIngredient({ brew_run_id: runId, section, addition_stage: stage ?? null, item_name: name, planned_qty: g, actual_qty: g, time_min: min === '' ? null : Number(min), sort_order: count, extra_notes: 'Added on the brew sheet' })
      setName(''); setQty(''); setMin('')
      onSaved()
    } finally { setBusy(false) }
  }
  return (
    <div className="ing-addline">
      <IngredientPicker value={name} section={section} ingredients={ingredients ?? []} onCommit={setName} width={200} />
      <label><input type="number" inputMode="decimal" step={kg ? '0.001' : '1'} value={qty} onChange={(e) => setQty(e.target.value)} style={{ width: 80 }} /> {kg ? 'kg' : 'g'}</label>
      {section === 'kettle' && <label><input type="number" inputMode="numeric" value={min} onChange={(e) => setMin(e.target.value)} style={{ width: 60 }} /> min</label>}
      <button className="secondary" onClick={add} disabled={busy || !name || !(Number(qty) > 0)}>+ Add</button>
    </div>
  )
}

// removable: lines can be removed even where nothing can be added (the whole-batch fermenter
// lines, e.g. no fresh yeast when repitching).
function IngredientList({ title, items, ingredients, onSaved, section, stage, removable = false }) {
  const [adding, setAdding] = useState(false)
  const [open, setOpen] = useState(false)
  const custom = useContext(CustomSheet)
  const editable = !!(custom?.runId && section)
  if (!editable && (!items || items.length === 0)) return null
  const showAdd = editable && (custom.full || open)
  // Recipe batches: an empty section is just its add button.
  if (editable && !custom.full && !open && !items?.length) return (
    <button className="secondary ing-addtoggle" onClick={() => setOpen(true)}>+ Add {title ? title.toLowerCase() : 'ingredient'}</button>
  )
  items = items ?? []
  const notAdded = items.filter((i) => !i.added_at)
  // Marks every ingredient in this section not yet added as added now.
  async function addAll() {
    setAdding(true)
    try {
      const now = new Date().toISOString()
      await Promise.all(notAdded.map((i) => updateBrewRunIngredient(i.id, { added_at: now })))
      onSaved()
    } finally {
      setAdding(false)
    }
  }
  return (
    <div style={{ marginTop: '0.75rem' }}>
      {title && (
        <div style={{ fontSize: '0.85rem', fontWeight: 600, color: '#333', marginBottom: '0.25rem' }}>{title}</div>
      )}
      <table>
        <thead>
          <tr>
            <th style={{ textAlign: 'left' }}>Item</th>
            <th style={{ textAlign: 'left' }}>When</th>
            <th style={{ textAlign: 'left' }}>Planned</th>
            <th style={{ textAlign: 'left' }}>Actual</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {items.map((item) => (
            <IngredientRow key={item.id} item={item} ingredients={ingredients} onSaved={onSaved} removable={editable || removable} />
          ))}
        </tbody>
      </table>
      {showAdd && <AddLine runId={custom.runId} section={section} stage={stage} ingredients={ingredients} onSaved={onSaved} count={items.length} />}
      {editable && !showAdd && <button className="secondary ing-addtoggle" onClick={() => setOpen(true)}>+ Add ingredient</button>}
      {items.length > 1 && (
        <button className="ing-addall" onClick={addAll} disabled={adding || !notAdded.length}>
          {!notAdded.length ? '✓ All added' : adding ? 'Adding…' : `Add all${title ? ` ${title.toLowerCase()}` : ''} (${notAdded.length})`}
        </button>
      )}
    </div>
  )
}

// Malt (grist) and hop additions (kettle/whirlpool) are entered/edited in Kg
// rather than grams — everything else (water chemistry, fermenter additions)
// stays in grams, since those are typically trace amounts. planned_qty/
// actual_qty are always stored in grams underneath either way.
function usesKg(section) {
  return section === 'grist' || section === 'kettle' || section === 'whirlpool'
}

function IngredientRow({ item, ingredients, onSaved, removable }) {
  const sheet = useContext(CustomSheet)
  const kg = usesKg(item.section)
  const toDisplay = (g) => (g == null ? '' : kg ? +(g / 1000).toFixed(3) : g)

  const [actual, setActual] = useState(toDisplay(item.actual_qty))
  const [saving, setSaving] = useState(false)

  async function saveName(name) {
    if (name === item.item_name) return
    setSaving(true)
    try {
      await updateBrewRunIngredient(item.id, { item_name: name })
      onSaved()
    } finally {
      setSaving(false)
    }
  }

  async function saveActual() {
    const value = actual === '' ? null : Number(actual) * (kg ? 1000 : 1)
    if (value === item.actual_qty) return
    setSaving(true)
    try {
      await updateBrewRunIngredient(item.id, { actual_qty: value })
      onSaved()
    } finally {
      setSaving(false)
    }
  }

  const changed = item.actual_qty !== item.planned_qty

  // Add stamps the time it went in; tapping the stamp undoes a mis-tap.
  async function toggleAdded() {
    if (item.added_at && !window.confirm(`Mark ${item.item_name} as not added?`)) return
    setSaving(true)
    try {
      await updateBrewRunIngredient(item.id, { added_at: item.added_at ? null : new Date().toISOString() })
      onSaved()
    } finally {
      setSaving(false)
    }
  }
  const addedTime = item.added_at ? new Date(item.added_at).toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit' }) : null

  return (
    <tr className={item.added_at ? 'ing-added' : ''}>
      <td>
        <IngredientPicker value={item.item_name} section={item.section} ingredients={ingredients ?? []} onCommit={saveName} disabled={saving} width={`${Math.max(16, String(item.item_name ?? '').length + 3)}ch`} />
      </td>
      <td style={{ color: '#666', fontSize: '0.85rem' }}>{item.timing_note ?? '—'}</td>
      <td style={{ color: '#666' }}>
        {item.bag_count != null
          ? `${item.bag_count} bag${item.bag_count === 1 ? '' : 's'} (${formatQty(item.planned_qty)})`
          : formatQty(item.planned_qty)}
      </td>
      <td>
        <input
          type="number"
          step={kg ? '0.001' : '1'}
          value={actual}
          onChange={(e) => setActual(e.target.value)}
          onBlur={saveActual}
          style={{ width: 90, ...(changed ? { borderColor: '#d9561f' } : {}) }}
          disabled={saving}
        />
        <span style={{ marginLeft: '0.25rem', fontSize: '0.75rem', color: '#888' }}>{kg ? 'kg' : 'g'}</span>
      </td>
      <td>
        {item.added_at
          ? <button className="ing-stamp" onClick={toggleAdded} disabled={saving} title="Tap to undo">✓ Added {addedTime}</button>
          : <button className="ing-add" onClick={toggleAdded} disabled={saving}>Add</button>}
        {removable && !item.added_at && (
          <button className="secondary" style={{ marginLeft: 4, padding: '0.2rem 0.5rem' }} aria-label={`Remove ${item.item_name}`} disabled={saving}
            onClick={async () => {
              if (!window.confirm(`Remove ${item.item_name} from this ${item.section === 'fermenter' ? 'batch' : 'turn'}?`)) return
              await deleteBrewRunIngredient(item.id)
              // No longer a repitch: back to a fresh pitch (gen 0).
              if (/^repitch/i.test(item.item_name) && sheet?.batchId) await undoRepitch(sheet.batchId)
              onSaved()
            }}>✕</button>
        )}
      </td>
    </tr>
  )
}

// Repitching instead of a fresh pitch: from a keg in the yeast bank (taking some of its kegs)
// or straight from another tank. This batch becomes that yeast's next gen.
const fmtDay = (d) => new Date(`${d}T00:00:00`).toLocaleDateString('en-AU', { day: 'numeric', month: 'short' })
function RepitchLine({ runId, batchId, count, ingredients, onSaved }) {
  const [sources, setSources] = useState(null)
  const [bank, setBank] = useState([])
  const [from, setFrom] = useState('')
  const [kg, setKg] = useState('')
  const [kegs, setKegs] = useState('1')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const open = sources != null
  async function start() {
    setError(null)
    try {
      const [s, b] = await Promise.all([listRepitchSources(batchId), listYeastBank()])
      setBank(b); setSources(s)
    } catch (e) { setError(e.message) }
  }
  const [kind, id] = from.split(':')
  const src = kind === 'tank' ? sources?.find((b) => b.id === id) : null
  const keg = kind === 'bank' ? bank.find((b) => b.id === id) : null
  const gen = keg ? keg.generation : src ? yeastGen(src) + 1 : null
  const kegsN = Number(kegs)
  const kegsOk = !keg || (kegsN > 0 && kegsN <= Number(keg.kegs_left))
  async function add() {
    setBusy(true); setError(null)
    try {
      const g = kg === '' ? null : Number(kg) * 1000
      if (keg) {
        const yeast = keg.yeast_name
        const at = keg.batches ? ` from #${keg.batches.batch_number}` : ''
        await addBrewRunIngredient({ brew_run_id: runId, section: 'fermenter', item_name: `Repitch${yeast ? ` ${yeast}` : ''} from yeast bank${at}, harvested ${fmtDay(keg.harvested_on)} (gen ${gen}, ${kegsN} keg${kegsN === 1 ? '' : 's'})`, planned_qty: g, actual_qty: g, sort_order: count, extra_notes: 'Repitched yeast (added on the brew sheet)' })
        await takeFromYeastBank(keg.id, kegsN)
        await upsertBatch({ id: batchId, yeast_generation: gen, yeast_source_batch_id: keg.source_batch_id, yeast_name: yeast, yeast_bank_id: keg.id, yeast_bank_kegs: kegsN })
      } else {
        const yeast = yeastName(src, ingredients)
        await addBrewRunIngredient({ brew_run_id: runId, section: 'fermenter', item_name: `Repitch${yeast ? ` ${yeast}` : ''} from ${tankLabel(src.tanks.name)} #${src.batch_number} (gen ${gen})`, planned_qty: g, actual_qty: g, sort_order: count, extra_notes: 'Repitched yeast (added on the brew sheet)' })
        await upsertBatch({ id: batchId, yeast_generation: gen, yeast_source_batch_id: src.id, yeast_name: yeast, yeast_bank_id: null, yeast_bank_kegs: null })
      }
      setSources(null); setFrom(''); setKg(''); setKegs('1')
      onSaved()
    } catch (e) { setError(e.message) } finally { setBusy(false) }
  }
  if (!open) return (
    <>
      <button className="secondary ing-addtoggle" onClick={start} disabled={!runId}>+ Repitch yeast</button>
      {error && <span style={{ color: 'crimson', marginLeft: 6 }}>{error}</span>}
    </>
  )
  return (
    <div className="ing-addline">
      <label>From
        <select value={from} onChange={(e) => setFrom(e.target.value)} autoFocus>
          <option value="">Pick yeast…</option>
          <optgroup label="Yeast bank">
            {bank.map((b) => (
              <option key={b.id} value={`bank:${b.id}`}>
                {b.yeast_name ?? 'Yeast'} · gen {b.generation} · harvested {fmtDay(b.harvested_on)}{b.batches ? ` from #${b.batches.batch_number}` : ''} · {Number(b.kegs_left)} keg{Number(b.kegs_left) === 1 ? '' : 's'}
              </option>
            ))}
            {!bank.length && <option disabled>Nothing in the bank</option>}
          </optgroup>
          <optgroup label="Straight from a tank">
            {[...sources].sort((a, b) => a.tanks.name.localeCompare(b.tanks.name, undefined, { numeric: true })).map((b) => {
              const g = yeastGen(b)
              const yeast = yeastName(b, ingredients)
              return (
                <option key={b.id} value={`tank:${b.id}`} disabled={g >= MAX_YEAST_GEN}>
                  {tankLabel(b.tanks.name)} · {b.beer_style} #{b.batch_number}{yeast ? ` · ${yeast}` : ''} · gen {g}{g >= MAX_YEAST_GEN ? ' (max, can’t repitch)' : ''}
                </option>
              )
            })}
          </optgroup>
        </select>
      </label>
      {keg && <label>Kegs <input type="number" inputMode="decimal" min="0.5" step="0.5" max={Number(keg.kegs_left)} value={kegs} onChange={(e) => setKegs(e.target.value)} style={{ width: 70 }} /></label>}
      <label>Slurry <input type="number" inputMode="decimal" step="0.1" value={kg} onChange={(e) => setKg(e.target.value)} style={{ width: 80 }} /> kg</label>
      <button onClick={add} disabled={busy || !(src || keg) || !kegsOk}>{gen != null ? `+ Add repitch (gen ${gen})` : '+ Add repitch'}</button>
      <button className="secondary" onClick={() => setSources(null)}>Cancel</button>
      {keg && !kegsOk && <span style={{ color: 'crimson' }}>Only {Number(keg.kegs_left)} left in that entry.</span>}
      {error && <span style={{ color: 'crimson' }}>{error}</span>}
    </div>
  )
}

// KO and Dip Hop additions (from the recipe's fermenter additions, held on the tank for the
// whole batch): shown with the yeast on Brew Day, and marked added here or on the Cellar.
const AT_KNOCKOUT = /^(ko|knock ?out|dip ?hop)/i
function KnockoutAdditions({ items, onSaved }) {
  const [busy, setBusy] = useState(null)
  const [actual, setActual] = useState({})
  const today = new Date().toLocaleDateString('en-CA')
  async function mark(a, added) {
    setBusy(a.id)
    try {
      const qty = actual[a.id] !== undefined && actual[a.id] !== '' ? Number(actual[a.id]) * 1000 : a.actual_qty ?? a.planned_qty
      await saveTankAddition({ id: a.id, added_on: added ? today : null, actual_qty: added ? qty : null })
      onSaved()
    } finally {
      setBusy(null)
    }
  }
  return (
    <table style={{ marginTop: '0.5rem' }}>
      <thead><tr><th>Item</th><th>When</th><th>Planned</th><th>Actual</th><th></th></tr></thead>
      <tbody>
        {items.map((a) => (
          <tr key={a.id}>
            <td style={{ fontWeight: 600 }}>{a.item_name}</td>
            <td style={{ color: '#666' }}>{a.timing_note}</td>
            <td>{formatQty(a.planned_qty == null ? null : Number(a.planned_qty))}</td>
            <td>
              {a.added_on ? formatQty(Number(a.actual_qty ?? a.planned_qty)) : (
                <><input type="number" step="0.001" placeholder={a.planned_qty != null ? String(Number(a.planned_qty) / 1000) : ''} value={actual[a.id] ?? ''} onChange={(e) => setActual({ ...actual, [a.id]: e.target.value })} style={{ width: 90 }} /> <span style={{ fontSize: '0.75rem', color: '#888' }}>kg</span></>
              )}
            </td>
            <td>
              {a.added_on
                ? <button className="secondary" disabled={busy === a.id} onClick={() => mark(a, false)}>✓ Added {a.added_on.slice(5)}</button>
                : <button disabled={busy === a.id} onClick={() => mark(a, true)}>Add</button>}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

function TurnStepper({ batchId, runNumber, run, recipe, turnVolumeL, kettleFillL = null, turnCount, masterIngredients, onSaved, isLastTurn, otherRuns = [], koAdditions = [], batchFermenterItems = null }) {
  const [buffer] = useBuffer()
  const [form, setForm] = useState(() => seedForm(batchId, runNumber, run))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(null)

  function applySaved(saved) {
    setForm((f) => ({ ...f, ...saved }))
    onSaved(saved)
  }

  function set(key, value) {
    setForm((f) => ({ ...f, [key]: value }))
  }

  // The first stage whose confirmed timestamp isn't set yet is the active,
  // editable one — everything before it is confirmed+locked, everything after
  // it isn't reachable yet.
  // Target KO pH range from the recipe, e.g. "5.0 to 5.2" (or one end of it).
  const koPhRange = (() => {
    const lo = recipe?.target_ko_ph_min, hi = recipe?.target_ko_ph_max
    if (lo != null && hi != null) return `${lo} to ${hi}`
    if (lo != null) return `≥ ${lo}`
    if (hi != null) return `≤ ${hi}`
    return null
  })()

  const activeIndex = STAGES.findIndex((s) => !form[s.confirmedField])
  const allConfirmed = activeIndex === -1

  // Knockout can't be confirmed without the KO volume, gravity and pH.
  const KO_REQUIRED = [['ko_flowmeter_l', 'volume'], ['whirlpool_gravity', 'gravity'], ['whirlpool_ph', 'pH']]
  const koMissing = KO_REQUIRED.filter(([k]) => !(Number(form[k]) > 0)).map(([, label]) => label)

  async function confirmStage(stage, fieldKeys) {
    if (stage.key === 'knockout' && koMissing.length) {
      setError(`Enter the knockout ${koMissing.join(', ')} before confirming knockout.`)
      return
    }
    setSaving(true)
    setError(null)
    try {
      const payload = blankToNull({
        id: form.id,
        ...Object.fromEntries(fieldKeys.map((k) => [k, form[k]])),
      })
      payload[stage.confirmedField] = new Date().toISOString()
      const saved = await upsertBrewRun(payload)
      applySaved(saved)
    } catch (e) {
      setError(e.message)
    } finally {
      setSaving(false)
    }
  }

  async function reopenStage(stage) {
    if (!form.id) return
    setSaving(true)
    setError(null)
    try {
      const saved = await upsertBrewRun({ id: form.id, [stage.confirmedField]: null })
      applySaved(saved)
    } catch (e) {
      setError(e.message)
    } finally {
      setSaving(false)
    }
  }

  // Every field saves as it's typed (a moment after the last keystroke, and straight away on
  // leaving the box or leaving the page). Confirm only locks the stage. Saves run one after
  // another so a new turn is only inserted once.
  const headerSave = useRef(Promise.resolve(form.id))
  const lastSaved = useRef(Object.fromEntries(Object.entries(run ?? {}).map(([k, x]) => [k, x == null ? null : String(x)])))
  const pending = useRef({}) // key -> { value, timer }
  function saveField(key, value) {
    const v = value === '' || value == null ? null : String(value)
    if (key in lastSaved.current && lastSaved.current[key] === v) return
    lastSaved.current[key] = v
    const known = form.id
    headerSave.current = headerSave.current.then(async (prev) => {
      const id = prev ?? known
      setError(null)
      try {
        const saved = await upsertBrewRun(id ? { id, [key]: v } : { batch_id: batchId, run_number: runNumber, [key]: v })
        // Turn 1's date is the batch's Date brewed.
        if (key === 'brew_date' && runNumber === 1 && v) await upsertBatch({ id: batchId, date_brewed: v })
        setForm((f) => ({ ...f, id: saved.id }))
        onSaved(saved)
        return saved.id
      } catch (e) {
        delete lastSaved.current[key]
        setError(`Not saved: ${e.message}`)
        return id
      }
    })
  }
  function saveSoon(key, value) {
    clearTimeout(pending.current[key]?.timer)
    pending.current[key] = { value, timer: setTimeout(() => { delete pending.current[key]; saveField(key, value) }, 700) }
  }
  function saveNow(key, value) {
    clearTimeout(pending.current[key]?.timer)
    delete pending.current[key]
    saveField(key, value)
  }
  // "Confirm pH adjustment": log the lactic acid as added on this turn and record the pH it
  // was taken to (the reading before goes in the line's note).
  async function confirmAcid({ field, section, stage, ml, fromPh, toPh }) {
    if (!form.id) return
    setError(null)
    try {
      const n = ingredients.filter((i) => i.section === section).length
      await addBrewRunIngredient({ brew_run_id: form.id, section, addition_stage: stage ?? null, item_name: 'Lactic Acid', planned_qty: Math.round(ml), actual_qty: Math.round(ml), added_at: new Date().toISOString(), sort_order: n, extra_notes: `pH adjustment: ${fromPh} to ${toPh}` })
      const v = String(toPh)
      set(field, v); saveNow(field, v)
      onSaved()
    } catch (e) { setError(`Not saved: ${e.message}`) }
  }
  // Leaving the page (or turn) mid-typing still saves what was typed.
  const flushRef = useRef(null)
  flushRef.current = () => { for (const [k, p] of Object.entries(pending.current)) saveNow(k, p.value) }
  useEffect(() => () => flushRef.current(), [])
  // The handlers a typed field needs: set the form, save as you type, save on leaving it.
  const typed = (key) => ({
    onChange: (e) => { set(key, e.target.value); saveSoon(key, e.target.value) },
    onBlur: (e) => saveNow(key, e.target.value),
  })

  const field = (key, label, type = 'text', width = 110) => (
    <label style={{ display: 'inline-block', marginRight: '0.75rem', marginBottom: '0.5rem' }}>
      <div style={{ fontSize: '0.8rem', color: '#555' }}>{label}</div>
      <input
        type={type}
        value={form[key] ?? ''}
        {...typed(key)}
        style={{ width }}
      />
    </label>
  )

  // This turn's snapshotted ingredient lines, split out by where each one
  // belongs on the brew sheet.
  // From the latest load (not the form's snapshot) so Add / Add all show straight away.
  const ingredients = run?.brew_run_ingredients ?? form.brew_run_ingredients ?? []
  // Biggest first, so the base malt is always at the top of the grist.
  const gristQty = (i) => Number(i.planned_qty ?? i.actual_qty ?? 0)
  const gristItems = ingredients.filter((i) => i.section === 'grist').sort((a, b) => gristQty(b) - gristQty(a))
  const mashWaterItems = ingredients.filter((i) => i.section === 'water' && i.addition_stage === 'mash')
  // In boil order: the longest boil (e.g. 60 min) first.
  const kettleItems = ingredients.filter((i) => i.section === 'kettle').sort((a, b) => Number(b.time_min ?? -1) - Number(a.time_min ?? -1))
  const kettleWaterItems = ingredients.filter((i) => i.section === 'water' && i.addition_stage === 'kettle')
  const whirlpoolItems = ingredients.filter((i) => i.section === 'whirlpool')
  // Whole-batch fermenter lines live on the first turn but show on every turn.
  const fermenterItems = batchFermenterItems ?? ingredients.filter((i) => i.section === 'fermenter')

  // Hops for this turn's boil and whirlpool, in boil order, so they can be weighed out
  // while lautering. A hop is anything in a Hops group on the Ingredients page or with an alpha acid.
  const hopNames = new Set(masterIngredients.filter((i) => /hop/i.test(i.unleashed_group ?? '') || i.alpha_acid_pct != null).map((i) => i.name))
  // Each hop's amount is this turn's own planned amount. What earlier turns actually put in
  // doesn't change it (no making up a short or over pour on the next turn).
  const boilHops = [...kettleItems, ...whirlpoolItems].filter((i) => hopNames.has(i.item_name)).map((h) => ({ ...h, need: Number(h.planned_qty ?? 0) }))

  // Target Strike Volume isn't a stored number — it's the grist bill for
  // this turn times the recipe's own liquor:grist ratio (defaults to 3:1, editable
  // per recipe). It uses what actually went in, so a malt swapped or cut on the day
  // (actual changed, a line added) gives the right strike volume.
  const gristKg = gristItems.reduce((sum, i) => sum + Number(i.actual_qty ?? i.planned_qty ?? 0), 0) / 1000
  const strikeVolumeL =
    recipe?.liquor_grist_ratio != null && gristKg > 0 ? gristKg * recipe.liquor_grist_ratio : null

  // Sparge Water Required = this turn's fixed total water budget, minus whatever strike water
  // actually went in (falling back to the computed Target Strike Volume above until the brewer
  // records an actual), minus however much sparge has already been added. Counts down as
  // AddSpargeControl tops up sparge_added_l.
  // Other turn sizes: the same 1.36 L of water per litre as the usual sizes. A high-gravity turn
  // (kettle filled past normal) needs the kettle fill plus about 1 L per kg of grain held back in
  // the mash (25 HL: about 3,040 L kettle + 362 kg grain = 3,400 L).
  const hgTurn = Number(kettleFillL) > 0 && Number(turnVolumeL) > 2500
  // High gravity mashes hotter (less fermentable wort) to make up for the body the dilution water takes out.
  const hgTemp = (t) => (t == null || t === '' ? t : hgTurn ? Number(t) + HG_MASH_UP : t)
  const totalWaterL = TOTAL_WATER_L[turnVolumeL]
    ?? (hgTurn ? Number(kettleFillL) + gristKg : Number(turnVolumeL) > 0 && Number(turnVolumeL) <= 2500 ? Number(turnVolumeL) * 1.36 : null)
  const actualStrikeL = form.mash_water_l !== '' && form.mash_water_l != null ? Number(form.mash_water_l) : null
  const strikeForSparge = actualStrikeL ?? strikeVolumeL
  const spargeAddedL = Number(form.sparge_added_l) || 0
  const spargeRequiredL =
    totalWaterL != null && strikeForSparge != null ? totalWaterL - strikeForSparge - spargeAddedL : null

  // Mash Efficiency: pre-boil gravity/volume vs. the grain bill's potential extract (Potential
  // PPG, set per-ingredient on the Ingredients page). Whichever's typed into the Boil fields
  // right now, before Confirm & Continue — same "live as you type" treatment as Target Strike
  // Volume/Sparge Water Required above.
  const potentialPpgByName = new Map(masterIngredients.map((i) => [i.name, i.potential_ppg]).filter(([, ppg]) => ppg != null))
  const mashEfficiencyPct = calcMashEfficiency(gristItems, potentialPpgByName, form.preboil_gravity, form.preboil_volume_l)

  // IBU (Tinseth estimate): kettle + whirlpool hops, using the KO gravity and flowmeter volume
  // (post-boil figures from older turns if that's all there is) as the batch reference point. Alpha Acid % is looked up live from the Ingredients master list,
  // same as Potential PPG above — it's an ingredient property, not a recipe-line one.
  const alphaAcidByName = new Map(masterIngredients.map((i) => [i.name, i.alpha_acid_pct]).filter(([, aa]) => aa != null))
  const estimatedIBU = calcIBU([...kettleItems, ...whirlpoolItems], alphaAcidByName, form.whirlpool_gravity || form.postboil_gravity, form.ko_flowmeter_l || form.postboil_volume_l)

  // Batches without a recipe (split / one-off) get a fully editable brew sheet.
  const customSheet = { runId: form.id ?? run?.id, batchId, full: !recipe || /no recipe/i.test(recipe.name ?? '') }

  return (
    <CustomSheet.Provider value={customSheet}>
    <div className="brewday-turn" style={{ background: '#fff', border: '1px solid #ddd', borderRadius: 6, padding: '1rem' }}>
      {error && <p style={{ color: 'crimson' }}>{error}</p>}

      <div>
        {field('brew_date', 'Date', 'date', 140)}
        {field('brewer', 'Brewer', 'text', 140)}
      </div>

      {/* Progress strip — a glance at where this turn is at */}
      <div style={{ display: 'flex', gap: '0.4rem', margin: '0.75rem 0 1rem', flexWrap: 'wrap' }}>
        {STAGES.map((s, i) => {
          const confirmed = !!form[s.confirmedField]
          const isActive = i === activeIndex
          return (
            <div
              key={s.key}
              style={{
                padding: '0.3rem 0.6rem',
                borderRadius: 4,
                fontSize: '0.8rem',
                background: confirmed ? '#e6f4e6' : isActive ? '#1a1a1a' : '#eef1f4',
                color: confirmed ? '#1a7a1a' : isActive ? '#fff' : '#999',
                border: `1px solid ${confirmed ? '#1a7a1a' : isActive ? '#1a1a1a' : '#ddd'}`,
              }}
            >
              {confirmed ? '✓ ' : ''}
              {s.label}
            </div>
          )
        })}
      </div>

      {STAGES.map((s, i) => {
        const confirmed = !!form[s.confirmedField]
        const isActive = i === activeIndex
        if (!confirmed && !isActive) return null // not reached yet — stays hidden/locked

        const fld = (key, label, type = 'text', width = 110) =>
          confirmed ? (
            <span key={key} style={{ display: 'inline-block', marginRight: '1.25rem', marginBottom: '0.5rem' }}>
              <div style={{ fontSize: '0.8rem', color: '#555' }}>{label}</div>
              <div>{form[key] || '—'}</div>
            </span>
          ) : (
            <span key={key}>{field(key, label, type, width)}</span>
          )

        return (
          <div key={s.key} style={{ marginBottom: '1rem', paddingBottom: '1rem', borderBottom: '1px solid #eee' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <strong>{s.label}</strong>
              {confirmed && (
                <button className="secondary" onClick={() => reopenStage(s)} disabled={saving}>
                  Reopen
                </button>
              )}
            </div>

            <div style={{ marginTop: '0.5rem' }}>
              {s.key === 'mash' && (
                <>
                  <div
                    style={{
                      display: 'flex',
                      gap: '1.5rem',
                      flexWrap: 'wrap',
                      marginBottom: '0.75rem',
                      padding: '0.6rem 0.75rem',
                      background: '#f4f6f8',
                      borderRadius: 4,
                    }}
                  >
                    <TargetValue label="Target Strike Temp" value={hgTemp(recipe?.target_strike_temp)} unit="°C" />
                    <TargetValue
                      label="Target Strike Volume"
                      value={strikeVolumeL != null ? strikeVolumeL.toFixed(0) : null}
                      unit="L"
                    />
                    <TargetValue label="Target Mash pH" value={recipe?.target_mash_ph} unit="" />
                    <TargetValue label="Mash Step 1" value={hgTemp(recipe?.mash_step_1_temp)} unit="°C" />
                    <TargetValue label="Mash Step 2" value={hgTemp(recipe?.mash_step_2_temp)} unit="°C" />
                    <TargetValue label="Mash Step 3" value={hgTemp(recipe?.mash_step_3_temp)} unit="°C" />
                    <TargetValue label="Mash Out" value={recipe?.mash_out_temp} unit="°C" />
                    {hgTurn && <span style={{ fontSize: '0.8rem', color: 'var(--ink2)', alignSelf: 'center' }}>High gravity: strike and mash steps {HG_MASH_UP}°C above the recipe, for the body lost to the dilution water.</span>}
                  </div>
                  {fld('strike_temp', 'Strike Temp', 'number', 110)}
                  {fld('mash_water_l', 'Actual Strike Volume (L)', 'number', 140)}
                  {fld('mash_temp', 'Mash Temp', 'number', 110)}
                  {fld('mash_ph', 'Mash pH', 'number', 100)}
                  <AcidHint
                    label="mash"
                    volumeL={Number(form.mash_water_l) || null}
                    ph={Number(form.mash_ph) || null}
                    target={Number(recipe?.target_mash_ph) || null}
                    perHl={buffer.mash}
                    onConfirm={form.id ? (ml, fromPh, toPh) => confirmAcid({ field: 'mash_ph', section: 'water', stage: 'mash', ml, fromPh, toPh }) : null}
                  />
                  <div style={{ marginTop: '0.5rem' }}>
                    <TimeButton
                      runId={form.id}
                      fieldKey="mash_in_time"
                      label="Mash In"
                      value={form.mash_in_time}
                      onSaved={applySaved}
                      autoFillKey="mash_end_time"
                      durationMin={recipe?.mash_duration_min}
                    />
                    <TimeButton
                      runId={form.id}
                      fieldKey="mash_end_time"
                      label="Mash End"
                      value={form.mash_end_time}
                      onSaved={applySaved}
                    />
                  </div>
                  <IngredientList title="Grist" section="grist" items={gristItems} ingredients={masterIngredients} onSaved={onSaved} />
                  <IngredientList title="Water (Mash)" section="water" stage="mash" items={mashWaterItems} ingredients={masterIngredients} onSaved={onSaved} />
                </>
              )}

              {s.key === 'lauter' && (
                <>
                  <div
                    style={{
                      display: 'flex',
                      gap: '1.5rem',
                      flexWrap: 'wrap',
                      alignItems: 'flex-end',
                      marginBottom: '0.75rem',
                      padding: '0.6rem 0.75rem',
                      background: '#f4f6f8',
                      borderRadius: 4,
                    }}
                  >
                    <TargetValue
                      label="Sparge Water Required"
                      value={spargeRequiredL != null ? spargeRequiredL.toFixed(0) : null}
                      unit="L"
                    />
                    {hgTurn && <span style={{ fontSize: '0.8rem', color: 'var(--ink2)' }}>High gravity: total water {Math.round(totalWaterL).toLocaleString()} L = kettle fill {Number(kettleFillL).toLocaleString()} L + about 1 L per kg of grain ({Math.round(gristKg)} kg)</span>}
                    <AddSpargeControl runId={form.id} addedSoFar={spargeAddedL} onSaved={applySaved} />
                  </div>
                  <div style={{ marginTop: '0.5rem' }}>
                    <TimeButton
                      runId={form.id}
                      fieldKey="lauter_start_time"
                      label="Lauter Start"
                      value={form.lauter_start_time}
                      onSaved={applySaved}
                      autoFillKey="lauter_end_time"
                      durationMin={recipe?.lauter_duration_min}
                    />
                    <TimeButton
                      runId={form.id}
                      fieldKey="lauter_end_time"
                      label="Lauter End"
                      value={form.lauter_end_time}
                      onSaved={applySaved}
                    />
                  </div>
                  {fld('first_runnings_gravity', '1st Runnings Grav.', 'number', 140)}
                  {fld('last_runnings_gravity', 'Last Runnings Grav.', 'number', 140)}
                  {boilHops.length > 0 && (
                    <div className="grab-hops">
                      <strong>Grab for the boil:</strong>{' '}
                      {boilHops.map((h) => `${h.item_name} ${formatQty(h.need)}${h.section === 'whirlpool' ? ' (whirlpool)' : h.time_min != null ? ` @ ${Number(h.time_min)} min` : ''}`).join(' · ')}
                    </div>
                  )}
                </>
              )}

              {s.key === 'boil' && (
                <>
                  <div style={{ display: 'flex', gap: '1.5rem', flexWrap: 'wrap', marginBottom: '0.75rem' }}>
                    <TargetValue label="Target Pre-Boil Gravity" value={recipe?.target_preboil_gravity} unit="" />
                    <TargetValue
                      label="Mash Efficiency (est.)"
                      value={mashEfficiencyPct != null ? mashEfficiencyPct.toFixed(0) : null}
                      unit="%"
                    />
                  </div>
                  <div style={{ marginTop: '0.5rem' }}>
                    <TimeButton
                      runId={form.id}
                      fieldKey="boil_start_time"
                      label="Boil Start"
                      value={form.boil_start_time}
                      onSaved={applySaved}
                      autoFillKey="boil_end_time"
                      durationMin={recipe?.boil_duration_min}
                    />
                    <TimeButton
                      runId={form.id}
                      fieldKey="boil_end_time"
                      label="Boil End"
                      value={form.boil_end_time}
                      onSaved={applySaved}
                    />
                  </div>
                  {fld('preboil_volume_l', 'Pre-Boil Vol (L)', 'number', 130)}
                  {fld('preboil_gravity', 'Pre-Boil Grav. (actual)', 'number', 130)}
                  <IngredientList title="Kettle" section="kettle" items={kettleItems} ingredients={masterIngredients} onSaved={onSaved} />
                  <IngredientList title="Water (Kettle)" section="water" stage="kettle" items={kettleWaterItems} ingredients={masterIngredients} onSaved={onSaved} />
                </>
              )}

              {s.key === 'knockout' && (
                <>
                  <IngredientList title="Whirlpool Additions" section="whirlpool" items={whirlpoolItems} ingredients={masterIngredients} onSaved={onSaved} />
                  {(recipe?.target_og != null || recipe?.ko_temp != null || estimatedIBU != null || koPhRange) && (
                    <div style={{ display: 'flex', gap: '1.5rem', flexWrap: 'wrap', marginBottom: '0.75rem' }}>
                      {recipe?.target_og != null && <TargetValue label="Target KO Gravity" value={recipe.target_og} unit="°P" />}
                      {recipe?.ko_temp != null && <TargetValue label="Target KO Temp" value={recipe.ko_temp} unit="°C" />}
                      {koPhRange && <TargetValue label="Target KO pH" value={koPhRange} unit="" />}
                      <TargetValue
                        label="IBU (est., Tinseth)"
                        value={estimatedIBU != null ? estimatedIBU.toFixed(0) : null}
                        unit=""
                      />
                    </div>
                  )}
                  <div style={{ marginTop: '0.5rem' }}>
                    <TimeButton
                      runId={form.id}
                      fieldKey="ko_start_time"
                      label="KO Start"
                      value={form.ko_start_time}
                      onSaved={applySaved}
                      autoFillKey="ko_end_time"
                      durationMin={recipe?.knockout_duration_min}
                    />
                    <TimeButton
                      runId={form.id}
                      fieldKey="ko_end_time"
                      label="KO End"
                      value={form.ko_end_time}
                      onSaved={applySaved}
                    />
                  </div>
                  {fld('ko_flowmeter_l', 'Flowmeter (L)', 'number', 120)}
                  {fld('whirlpool_gravity', 'Gravity', 'number', 110)}
                  {fld('whirlpool_ph', 'pH', 'number', 100)}
                  {koPhRange && form.whirlpool_ph !== '' && form.whirlpool_ph != null && (() => {
                    const ph = Number(form.whirlpool_ph)
                    const lo = Number(recipe.target_ko_ph_min), hi = Number(recipe.target_ko_ph_max)
                    const out = (recipe.target_ko_ph_min != null && ph < lo) || (recipe.target_ko_ph_max != null && ph > hi)
                    return <span style={{ marginLeft: '0.5rem', fontWeight: 600, color: out ? '#b00020' : '#1b6e2e' }}>{out ? `Outside ${koPhRange}` : 'In range'}</span>
                  })()}
                  <KoPhPrompt
                    runNumber={runNumber}
                    turnCount={turnCount}
                    otherRuns={otherRuns}
                    volumeL={Number(form.ko_flowmeter_l) || Number(turnVolumeL) || null}
                    turnVolumeL={Number(turnVolumeL) || null}
                    ph={Number(form.whirlpool_ph) || null}
                    recipe={recipe}
                    perHl={buffer.wort}
                    onConfirm={form.id ? (ml, fromPh, toPh) => confirmAcid({ field: 'whirlpool_ph', section: 'kettle', stage: null, ml, fromPh, toPh }) : null}
                  />
                  {isLastTurn && (
                    <DilutionPrompt
                      turns={[...otherRuns, { ...form, run_number: runNumber }]}
                      targetPlato={recipe?.target_og}
                      water={form.correction_l}
                      onWater={(v) => { set('correction_l', v); saveSoon('correction_l', v) }}
                      onCommit={(v) => saveNow('correction_l', v)}
                      locked={confirmed}
                    />
                  )}
                </>
              )}
            </div>

            {!confirmed && (
              <button
                onClick={() =>
                  confirmStage(
                    s,
                    s.key === 'mash'
                      ? ['strike_temp', 'mash_water_l', 'mash_temp', 'mash_ph']
                      : s.key === 'lauter'
                      ? ['first_runnings_gravity', 'last_runnings_gravity']
                      : s.key === 'boil'
                      ? ['preboil_volume_l', 'preboil_gravity']
                      : ['ko_flowmeter_l', 'whirlpool_gravity', 'whirlpool_ph', ...(isLastTurn ? ['correction_l'] : [])]
                  )
                }
                disabled={saving || (s.key === 'knockout' && koMissing.length > 0)}
                title={s.key === 'knockout' && koMissing.length ? `Needs the knockout ${koMissing.join(', ')}` : undefined}
                style={{ marginTop: '0.5rem' }}
              >
                {saving ? 'Saving…' : `Confirm ${s.label} & Continue`}
              </button>
            )}
            {!confirmed && s.key === 'knockout' && koMissing.length > 0 && (
              <p style={{ color: '#b00020', fontSize: '0.85rem', margin: '0.35rem 0 0' }}>
                Enter the knockout {koMissing.join(', ')} to confirm knockout.
              </p>
            )}
          </div>
        )
      })}

      {allConfirmed && <p style={{ color: '#1a7a1a', fontWeight: 600 }}>✓ Turn {runNumber} complete</p>}

      {/* Not gated to a stage — fermentation isn't time-tracked on this sheet, but
          pitching/dry-hopping happens right around knockout so it's worth showing here. */}
      {(form.id ?? run?.id) && (
        <div style={{ marginTop: '1rem', paddingTop: '1rem', borderTop: '1px solid #eee' }}>
          <strong>Fermenter Additions · whole batch{turnVolumeL && turnCount ? ` (${(turnVolumeL * turnCount).toLocaleString()} L)` : ''}</strong>
          <p style={{ color: '#666', fontSize: '0.8rem', margin: '0.25rem 0 0' }}>
            For the whole batch, not this turn. Not gated to a stage: visible any time so you can see what's coming, or confirm what got pitched.
          </p>
          {fermenterItems.length > 0 && <IngredientList items={fermenterItems} ingredients={masterIngredients} onSaved={onSaved} removable />}
          {koAdditions.length > 0 && <KnockoutAdditions items={koAdditions} onSaved={onSaved} />}
          {/* Whole-batch lines live on turn 1. */}
          <RepitchLine runId={runNumber === 1 ? form.id ?? run?.id : otherRuns.find((r) => r.run_number === 1)?.id ?? form.id ?? run?.id} batchId={batchId} count={fermenterItems.length} ingredients={masterIngredients} onSaved={onSaved} />
        </div>
      )}

      <label style={{ display: 'block', marginTop: '0.5rem' }}>
        Notes
        <br />
        <textarea
          value={form.notes ?? ''}
          {...typed('notes')}
          rows={2}
          style={{ width: '100%' }}
        />
      </label>
    </div>
    </CustomSheet.Provider>
  )
}

// "Split from #433" on a beer split off another batch, and "Split off: #442 (1,000 L)" on its parent.
function SplitLinks({ batch }) {
  const [parent, setParent] = useState(null)
  const [splits, setSplits] = useState([])
  useEffect(() => {
    if (batch.parent_batch_id) getParent(batch.parent_batch_id).then(setParent).catch(() => {})
    else setParent(null)
    listSplits(batch.id).then(setSplits).catch(() => {})
  }, [batch.id, batch.parent_batch_id])
  if (!parent && !splits.length) return null
  const fmtD = (d) => (d ? new Date(`${d}T00:00:00`).toLocaleDateString('en-AU', { day: 'numeric', month: 'short' }) : '')
  return (
    <p style={{ color: 'var(--ink2)', marginTop: '-0.5rem' }}>
      {parent && <>Split from <Link to={`/batches/${parent.id}`}>#{parent.batch_number} {parent.beer_style}</Link>: {Number(batch.split_l).toLocaleString()} L on {fmtD(batch.split_date)}.</>}
      {parent && splits.length > 0 && ' '}
      {splits.length > 0 && <>Split off: {splits.map((c, i) => <span key={c.id}>{i ? ', ' : ''}<Link to={`/batches/${c.id}`}>#{c.batch_number} {c.beer_style}</Link> ({Number(c.split_l).toLocaleString()} L, {fmtD(c.split_date)})</span>)}.</>}
    </p>
  )
}

export default function BatchDetailPage() {
  const { id } = useParams()
  const navigate = useNavigate()
  const [batch, setBatch] = useState(null)
  const [tanks, setTanks] = useState([])
  const [ingredients, setIngredients] = useState([])
  const [loading, setLoading] = useState(true)

  function refresh() {
    Promise.all([getBatch(id), listTanks(), listIngredients()])
      .then(async ([b, t, i]) => {
        // Yeast spread over every turn (older batches): fold it onto turn 1 as the whole batch.
        if (await consolidateFermenterLines(b).catch(() => false)) b = await getBatch(id)
        setBatch(b)
        setTanks(t)
        setIngredients(i)
      })
      .finally(() => setLoading(false))
  }

  useEffect(refresh, [id])

  async function remove() {
    if (!confirm(`Delete batch ${batch.batch_number}? This cannot be undone.`)) return
    await deleteBatch(batch.id)
    navigate('/batches')
  }

  if (loading || !batch) return <p>Loading…</p>

  return (
    <BatchDetailContent
      batch={batch}
      tanks={tanks}
      ingredients={ingredients}
      remove={remove}
      refresh={refresh}
    />
  )
}

function BatchDetailContent({ batch, tanks, ingredients, remove, refresh }) {
  const runsByNumber = Object.fromEntries((batch.brew_runs ?? []).map((r) => [r.run_number, r]))
  const existingRunNumbers = Object.keys(runsByNumber).map(Number)
  // How many turn tabs to show: the turn_quantity set by the Add Brew wizard, or
  // (for older batches created before this existed) however many brew_runs rows
  // already exist, or at least 1.
  const turnCount = batch.turn_quantity || Math.max(existingRunNumbers.length, 1)
  const turnNumbers = Array.from({ length: turnCount }, (_, i) => i + 1)

  const [activeTurn, setActiveTurn] = useState(1)
  const [turnMenu, setTurnMenu] = useState(null) // right-click on a turn tab: { n, x, y }
  const [splitTurn, setSplitTurn] = useState(null) // turn number being split

  // Brew day ends with Complete brew (below the turns) once every turn is knocked out.
  const allKnockedOut = turnNumbers.every((n) => runsByNumber[n]?.knockout_confirmed_at)
  // Sheet opens on Fermentation; the Add Brew wizard links straight to ?view=brewday.
  const [searchParams, setSearchParams] = useSearchParams()
  // RTD blends have a blend sheet instead of brew turns and fermentation.
  const rtd = !!batch.recipes?.is_rtd
  // A beer split off another batch was never brewed itself: no Brew Day tab.
  const views = rtd ? [['blend', 'Blend'], ['details', 'Batch Details']]
    : batch.parent_batch_id ? [['fermentation', 'Fermentation'], ['details', 'Batch Details']]
    : [['fermentation', 'Fermentation'], ['brewday', 'Brew Day'], ['details', 'Batch Details']]
  const view = views.some(([k]) => k === searchParams.get('view')) ? searchParams.get('view') : views[0][0]
  const brewDay = view === 'brewday'

  async function addAnotherTurn() {
    const nextNumber = turnCount + 1
    if (nextNumber > MAX_TURNS_PER_TANK) return
    const newRun = await upsertBrewRun({ batch_id: batch.id, run_number: nextNumber })
    // Snapshot this new turn's planned ingredients from the recipe too, same as
    // the Add Brew wizard does — otherwise a manually-added turn would show no
    // ingredient list at all.
    if (batch.recipes && batch.turn_volume_l) {
      // No yeast on the new turn: the whole-batch fermenter lines (turn 1) grow instead.
      await snapshotBrewRunIngredients(newRun.id, batch.recipes, batch.turn_volume_l, {}, 0)
      await rescaleFermenterLines(batch.brew_runs ?? [], batch.turn_volume_l * turnCount, batch.turn_volume_l * nextNumber, batch.id)
    }
    if (!batch.turn_quantity || batch.turn_quantity < nextNumber) {
      await upsertBatch({ id: batch.id, turn_quantity: nextNumber, ...(batch.turn_volume_l ? { target_volume_l: batch.turn_volume_l * nextNumber } : {}) })
    }
    setActiveTurn(nextNumber)
    refresh()
  }

  return (
    <div>
      {/* Fixed to the viewport (not the page) — stays halfway up the screen as you
          scroll, so a turn is always one tap away regardless of where you are on the
          brewsheet. Labelled with the turn they'd take you to; hidden at either end. */}
      {brewDay && activeTurn > 1 && (
        <button
          onClick={() => setActiveTurn(activeTurn - 1)}
          style={{ position: 'fixed', left: '0.5rem', top: '50%', transform: 'translateY(-50%)', zIndex: 10 }}
        >
          ← Turn {activeTurn - 1}
        </button>
      )}
      {brewDay && activeTurn < turnCount && (
        <button
          onClick={() => setActiveTurn(activeTurn + 1)}
          style={{ position: 'fixed', right: '0.5rem', top: '50%', transform: 'translateY(-50%)', zIndex: 10 }}
        >
          Turn {activeTurn + 1} →
        </button>
      )}

      <h1>Batch {batch.batch_number}</h1>
      <p style={{ color: '#666' }}>
        <BeerDot name={batch.beer_style || batch.recipes?.name} />{batch.recipes?.name} — {batch.recipes?.style}
        {batch.turn_volume_l && batch.turn_quantity
          ? ` · ${turnCount} turn${turnCount === 1 ? '' : 's'} × ${batch.turn_volume_l}L = ${batch.target_volume_l ?? batch.turn_volume_l * turnCount}L total` + (Number(batch.kettle_fill_l) > 0 && Number(batch.turn_volume_l) > 2500 ? ` (high gravity: kettle to ${Number(batch.kettle_fill_l).toLocaleString()} L, diluted at KO)` : '')
          : ''}
      </p>
      <SplitLinks batch={batch} />

      <div style={{ display: 'flex', gap: '0.5rem', borderBottom: '2px solid var(--line)', marginBottom: '1rem' }}>
        {views.map(([key, label]) => (
          <button
            key={key}
            className={view === key ? '' : 'secondary'}
            onClick={() => setSearchParams(key === views[0][0] ? {} : { view: key }, { replace: true })}
            style={{ borderBottomLeftRadius: 0, borderBottomRightRadius: 0, marginBottom: -2 }}
          >
            {label}
          </button>
        ))}
      </div>

      {view === 'blend' && <BlendSheet batch={batch} onChanged={refresh} />}
      {view === 'fermentation' && <FermentationSection batch={batch} og={actualOg(batch)} check={abvCheck(batch)} onChanged={refresh} />}

      {brewDay && (
      <>
      <div style={{ display: 'flex', gap: '0.5rem', marginBottom: '1rem', flexWrap: 'wrap' }}>
        {turnNumbers.map((n) => {
          const run = runsByNumber[n]
          const complete = run && STAGES.every((s) => !!run[s.confirmedField])
          return (
            <button
              key={n}
              className={activeTurn === n ? '' : 'secondary'}
              onClick={() => setActiveTurn(n)}
              onContextMenu={(e) => { e.preventDefault(); if (run) setTurnMenu({ n, x: e.clientX, y: e.clientY }) }}
              title="Right-click to split this turn"
            >
              {complete ? '✓ ' : ''}Turn {n}
            </button>
          )
        })}
        {turnCount < MAX_TURNS_PER_TANK && (
          <button className="secondary" onClick={addAnotherTurn}>
            + Add another turn ({turnCount}/{MAX_TURNS_PER_TANK} used)
          </button>
        )}
        {runsByNumber[activeTurn] && (
          <button className="secondary" onClick={() => setSplitTurn(activeTurn)}>Split turn {activeTurn}…</button>
        )}
      </div>
      {turnCount >= MAX_TURNS_PER_TANK && (
        <p style={{ color: '#666', fontSize: '0.85rem', marginTop: '-0.5rem' }}>
          This tank is at its 4-turn maximum.
        </p>
      )}

      {turnNumbers.map((n) => (
        <div key={n} style={{ display: activeTurn === n ? 'block' : 'none', marginBottom: '2rem' }}>
          <TurnStepper
            batchId={batch.id}
            runNumber={n}
            run={runsByNumber[n]}
            recipe={batch.recipes}
            turnVolumeL={batch.turn_volume_l}
            kettleFillL={batch.kettle_fill_l}
            masterIngredients={ingredients}
            onSaved={refresh}
            isLastTurn={n === turnCount}
            turnCount={turnCount}
            otherRuns={(batch.brew_runs ?? []).filter((r) => r.run_number !== n)}
            koAdditions={(batch.tank_additions ?? []).filter((t) => AT_KNOCKOUT.test(String(t.timing_note ?? '').trim()))}
            batchFermenterItems={(batch.brew_runs ?? []).flatMap((r) => (r.brew_run_ingredients ?? []).filter((i) => i.section === 'fermenter'))}
          />
        </div>
      ))}

      {turnMenu && (
        <div className="sc-menu-back" onClick={() => setTurnMenu(null)} onContextMenu={(e) => { e.preventDefault(); setTurnMenu(null) }}>
          <div className="sc-menu" style={{ left: Math.min(turnMenu.x, window.innerWidth - 290), top: turnMenu.y + 4 }} onClick={(e) => e.stopPropagation()}>
            <div className="sc-menu-title">Turn {turnMenu.n}</div>
            <button className="sc-menu-item" onClick={() => { setSplitTurn(turnMenu.n); setTurnMenu(null) }}>Split this turn…</button>
          </div>
        </div>
      )}
      {splitTurn && runsByNumber[splitTurn] && (
        <SplitTurnDialog batch={batch} run={runsByNumber[splitTurn]} onClose={() => setSplitTurn(null)} onDone={refresh} />
      )}

      <CompleteBrew
        batch={batch}
        allKnockedOut={allKnockedOut}
        onDone={() => { refresh(); setSearchParams({}, { replace: true }) }}
      />
      </>
      )}

      {view === 'details' && <BatchDetails batch={batch} tanks={tanks} ingredients={ingredients} remove={remove} onChanged={refresh} />}

    </div>
  )
}

// Batch Details: a read-only summary of what's been recorded on Brew Day, Fermentation,
// Cellar and Packaging. Nothing here is typed in.
const fmtDate = (d) => (d ? new Date(`${d}T00:00:00`).toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' }) : null)
const fx = (v, dp, unit = '') => (v == null || Number.isNaN(Number(v)) ? null : `${Number(v).toFixed(dp)}${unit}`)

function Fact({ label, value, from, children }) {
  return (
    <div className="bd-fact">
      <div className="bd-label">{label}</div>
      <div className={'bd-value' + (value == null ? ' bd-empty' : '')}>{value ?? 'Not yet'}</div>
      {from && <div className="bd-from">{from}</div>}
      {children}
    </div>
  )
}

// Admins can set the batch number by hand (e.g. to match the old sheets); it must not clash.
function BatchNumberOverride({ batch, onChanged }) {
  const [editing, setEditing] = useState(false)
  const [val, setVal] = useState('')
  const [error, setError] = useState(null)
  async function save() {
    setError(null)
    const v = val.trim()
    try {
      if (await batchNumberTaken(v, batch.id)) return setError(`Batch ${v} already exists`)
      await upsertBatch({ id: batch.id, batch_number: v })
      setEditing(false)
      onChanged()
    } catch (e) { setError(e.message) }
  }
  if (!editing) return (
    <div className="bd-override">
      <button className="secondary" onClick={() => { setVal(batch.batch_number ?? ''); setEditing(true) }}>Change</button>
    </div>
  )
  return (
    <div className="bd-override">
      <input value={val} onChange={(e) => setVal(e.target.value)} aria-label="Batch number" autoFocus />
      <button onClick={save} disabled={!val.trim() || val.trim() === String(batch.batch_number)}>Save</button>
      <button className="secondary" onClick={() => { setEditing(false); setError(null) }}>Cancel</button>
      {error && <span style={{ color: 'crimson' }}>{error}</span>}
    </div>
  )
}

// Admins can override the Actual OG (e.g. a lab reading); clearing it goes back to the KO gravities.
function OgOverride({ batch, onChanged }) {
  const [editing, setEditing] = useState(false)
  const [val, setVal] = useState('')
  const [error, setError] = useState(null)
  async function save(v) {
    setError(null)
    try {
      await upsertBatch({ id: batch.id, og_override: v === '' || v == null ? null : Number(v) })
      setEditing(false)
      onChanged()
    } catch (e) { setError(e.message) }
  }
  if (!editing) return (
    <div className="bd-override">
      <button className="secondary" onClick={() => { setVal(batch.og_override ?? ''); setEditing(true) }}>{batch.og_override != null ? 'Change override' : 'Override'}</button>
      {batch.og_override != null && <button className="secondary" onClick={() => save(null)}>Clear</button>}
    </div>
  )
  return (
    <div className="bd-override">
      <input type="number" step="0.1" inputMode="decimal" value={val} onChange={(e) => setVal(e.target.value)} aria-label="Actual OG override (°P)" autoFocus />
      <span>°P</span>
      <button onClick={() => save(val)} disabled={val === ''}>Save</button>
      <button className="secondary" onClick={() => setEditing(false)}>Cancel</button>
      {error && <span style={{ color: 'crimson' }}>{error}</span>}
    </div>
  )
}

function BatchDetails({ batch, tanks, ingredients, remove, onChanged }) {
  const { isAdmin } = useAuth()
  const [sessions, setSessions] = useState([])
  useEffect(() => { listPackagingSessions(batch.id).then(setSessions).catch(() => setSessions([])) }, [batch.id])
  const f = batchFigures(batch, sessions)
  const est = batchIbuSrm(batch, ingredients)
  const eff = batchEfficiency(batch, ingredients)
  const perTurn = (k) => (eff.turns.filter((t) => t[k] != null).length > 1 ? `. Turns: ${eff.turns.filter((t) => t[k] != null).map((t) => `${t.run}: ${t[k].toFixed(0)}%`).join(', ')}` : '')
  const target = (v) => (v != null && v !== '' ? `Recipe target ${v}` : 'Estimated from Brew Day')
  const tank = tanks.find((t) => t.id === batch.tank_id)
  const turns = batch.turn_quantity || (batch.brew_runs ?? []).length
  const p = f.packed
  const packedText = [p.cubes && `${p.cubes} cubes`, p.kegs_50 && `${p.kegs_50} × 50 L`, p.kegs_30 && `${p.kegs_30} × 30 L`, p.kegs_20 && `${p.kegs_20} × 20 L`].filter(Boolean).join(', ')
  const packDate = f.packFrom ? (f.packFrom === f.packTo ? fmtDate(f.packFrom) : `${fmtDate(f.packFrom)} to ${fmtDate(f.packTo)}`) : null

  return (
    <>
      <section className="bd-card">
        <h3>Batch</h3>
        <div className="bd-grid">
          <Fact label="Batch #" value={batch.batch_number} from="Next number on Add Brew">
            {isAdmin && <BatchNumberOverride batch={batch} onChanged={onChanged} />}
          </Fact>
          <Fact label="Status" value={statusLabel(batch.status)} from="Moves on with Brew Day, knockout, chill (ticked on the schedule) and packaging" />
          <Fact label="Beer" value={batch.recipes?.name} from={batch.recipes?.style} />
          <Fact label="Date brewed" value={fmtDate(batch.date_brewed)} from="Add Brew" />
          <Fact label="Tank" value={tank ? tankLabel(tank.name) : null} from="Brew Day tank step / Cellar transfer" />
          <Fact label="Turns" value={turns ? `${f.turnsDone} of ${turns} knocked out` : null} from={batch.turn_volume_l ? `${batch.turn_volume_l} L each` : null} />
          <Fact label="Target volume" value={fx(batch.target_volume_l, 0, ' L')} from="Add Brew" />
          <Fact label="Yeast" value={yeastName(batch, ingredients) ? `${yeastName(batch, ingredients)} · gen ${yeastGen(batch)}` : `gen ${yeastGen(batch)}`} from={batch.yeast_source_batch_id ? 'Repitched on Brew Day' : 'Fresh pitch (gen 0)'} />
        </div>
      </section>

      <section className="bd-card">
        <h3>Gravity, ABV, IBU &amp; colour</h3>
        <div className="bd-grid">
          <Fact label="Actual OG" value={fx(f.og, 1, ' °P')} from={batch.og_override != null ? null : (turns > 1 ? 'KO gravity, turns weighted by volume' : 'KO gravity on Brew Day') + (f.dilutionL ? ', after dilution' : '')}>
            {isAdmin && <OgOverride batch={batch} onChanged={onChanged} />}
          </Fact>
          <Fact label="Average KO pH" value={fx(batchKoPh(batch), 2)} from={(() => {
            const lo = batch.recipes?.target_ko_ph_min, hi = batch.recipes?.target_ko_ph_max
            const range = lo != null || hi != null ? `Recipe ${lo ?? '?'} to ${hi ?? '?'}` : null
            return [turns > 1 ? 'KO pH, turns weighted by volume' : 'KO pH on Brew Day', range].filter(Boolean).join(' · ')
          })()} />
          <Fact label="Actual FG" value={fx(f.fg?.plato, 1, ' °P')} from={f.fg ? `Latest fermentation reading, ${fmtDate(f.fg.date)}` : 'Fermentation readings'} />
          <Fact label="ABV" value={fx(abvCheck(batch).abv, 2, '%')} from={(() => {
            const c = abvCheck(batch)
            return [
              c.blendedL ? `Actual OG and FG (${fx(c.ownAbv, 2, '%')}) blended by volume with ${Math.round(c.blendedL).toLocaleString()} L blended in` : 'From actual OG and FG',
              batch.daw_added_l > 0 && batch.fv_to_bbt_l > 0 ? `after ${Math.round(batch.daw_added_l).toLocaleString()} L DAW` : null,
            ].filter(Boolean).join(', ')
          })()} />
          <Fact label="IBU (est.)" value={fx(est.ibu, 0)} from={target(batch.recipes?.target_ibu)} />
          <Fact label="SRM (est.)" value={fx(est.srm, 1)} from={target(batch.recipes?.target_srm)} />
          <Fact label="Target ABV" value={fx(f.targetAbv, 1, '%')} from={f.targetAbv != null ? `Recipe${f.targetOg != null ? `: OG ${f.targetOg} °P, FG ${f.targetFg ?? '?'} °P` : ''}` : 'Set on the recipe'} />
        </div>
        <div style={{ marginTop: '0.75rem' }}><AbvFlag check={abvCheck(batch)} compact /></div>
      </section>

      <section className="bd-card">
        <h3>Efficiency</h3>
        <div className="bd-grid">
          <Fact label="Conversion efficiency" value={fx(eff.conversion, 0, '%')} from={eff.conversion != null ? `1st runnings gravity vs the most the strike water could hold${perTurn('conversion')}` : 'Needs 1st runnings gravity and actual strike volume on Brew Day, and PPG for every malt'} />
          <Fact label="Mash efficiency" value={fx(eff.mash, 0, '%')} from={eff.mash != null ? `Pre-boil gravity × volume vs the grist's potential${perTurn('mash')}` : 'Needs pre-boil gravity and volume on Brew Day, and PPG for every malt'} />
          <Fact label="Brewhouse efficiency" value={fx(eff.brewhouse, 0, '%')} from={eff.brewhouse != null ? `KO gravity × KO volume vs the grist's potential${perTurn('brewhouse')}` : 'Needs KO gravity and volume on Brew Day, and PPG for every malt'} />
        </div>
      </section>

      <section className="bd-card">
        <h3>Volumes</h3>
        <div className="bd-grid">
          <Fact label="Brewhouse yield" value={fx(f.yieldL, 0, ' L')} from={f.dilutionL ? `Knockout flowmeter + ${Math.round(f.dilutionL)} L dilution water` : 'Knockout flowmeter, all turns'} />
          <Fact label="FV to BBT" value={fx(batch.fv_to_bbt_l, 0, ' L')} from={batch.bbt_transfer_date ? `Cellar transfer, ${fmtDate(batch.bbt_transfer_date)}` : 'Cellar transfer'} />
          <Fact label="In brite tank" value={fx(bbtLitres(batch), 0, ' L')} from={['FV to BBT', volumeNet(batch, 'bt') ? `${volumeNet(batch, 'bt') > 0 ? '+' : '-'} ${Math.abs(Math.round(volumeNet(batch, 'bt'))).toLocaleString()} L blended / dumped` : null, batch.daw_added_l > 0 ? `+ ${Math.round(batch.daw_added_l).toLocaleString()} L DAW` : '(no DAW added)'].filter(Boolean).join(' ')} />
          <Fact label="DAW added" value={batch.daw_added_l > 0 ? `${Math.round(batch.daw_added_l).toLocaleString()} L` : null} from={batch.daw_added_at ? `Confirmed on Packaging, ${fmtDate(batch.daw_added_at.slice(0, 10))}` : 'Confirmed on Packaging'} />
          <Fact label="Packaged" value={f.packedLitres ? `${f.packedLitres.toLocaleString()} L` : null} from={packedText || 'Packaging sessions'} />
          <Fact label="Package date" value={packDate} from="Packaging sessions" />
        </div>
        {volumeChanges(batch).length > 0 && (
          <div style={{ marginTop: '0.75rem' }}>
            <strong>Dumps and blends</strong>
            <VolumeChangeList batch={batch} />
          </div>
        )}
      </section>

      <PackagedTable sessions={sessions} />

      <IngredientsUsed batch={batch} ingredients={ingredients} />

      <div style={{ margin: '1.5rem 0 2rem' }}>
        <button className="secondary" onClick={remove}>Delete batch</button>
      </div>
    </>
  )
}

// What was packed, session by session, for building the packaging assemblies in Unleashed.
const PACK_COLS = [
  ['cubes', 'Cubes', 6],
  ['kegs_50', '50 L kegs', 50],
  ['kegs_30', '30 L kegs', 30],
  ['kegs_20', '20 L kegs', 20],
]

// Can DO readings from a session's checks: every fill-head reading (heads 1 to 6, or the
// single reading on older checks).
function canDos(session) {
  const out = []
  for (const c of session.packaging_do_checks ?? []) {
    const heads = [1, 2, 3, 4, 5, 6].map((h) => c[`head_${h}`]).filter((v) => v != null && v !== '')
    out.push(...(heads.length ? heads : c.do_ppb != null ? [c.do_ppb] : []).map(Number))
  }
  return out
}
const dash = (v, dp = 0) => (v == null || v === '' ? '—' : Number(v).toFixed(dp))

function PackagedTable({ sessions }) {
  const cols = PACK_COLS.filter(([k]) => sessions.some((s) => Number(s[k])))
  const litres = (s) => PACK_COLS.reduce((a, [k, , l]) => a + (Number(s[k]) || 0) * l, 0)
  const total = Object.fromEntries(PACK_COLS.map(([k]) => [k, sessions.reduce((a, s) => a + (Number(s[k]) || 0), 0)]))
  return (
    <section className="bd-card">
      <h3>Packaged &amp; QC</h3>
      {!sessions.length ? (
        <p className="bd-empty" style={{ margin: 0 }}>Nothing packaged yet. Pack-off sessions on the Packaging tab show here.</p>
      ) : (
        <div style={{ overflowX: 'auto' }}>
          <table className="bd-table">
            <thead>
              <tr>
                <th>Session</th>
                <th>Date</th>
                <th>Operator</th>
                {cols.map(([k, label]) => <th key={k} className="num">{label}</th>)}
                <th className="num">Litres</th>
                <th className="num bd-qc">Tank CO₂ (vols)</th>
                <th className="num bd-qc">Tank DO (ppb)</th>
                <th className="num bd-qc">Can DO avg / max (ppb)</th>
              </tr>
            </thead>
            <tbody>
              {sessions.map((s, i) => (
                <tr key={s.id}>
                  <td>{i + 1}</td>
                  <td>{fmtDate(s.package_date) ?? '—'}</td>
                  <td>{s.operator || '—'}</td>
                  {cols.map(([k]) => <td key={k} className="num">{Number(s[k]) ? Number(s[k]).toLocaleString() : ''}</td>)}
                  <td className="num">{litres(s).toLocaleString()}</td>
                  <td className="num bd-qc">{dash(s.co2_vols, 2)}</td>
                  <td className="num bd-qc">{dash(s.do_ppb)}</td>
                  <td className="num bd-qc">{(() => {
                    const d = canDos(s)
                    if (!d.length) return '—'
                    const avg = d.reduce((a, x) => a + x, 0) / d.length
                    return `${Math.round(avg)} / ${Math.round(Math.max(...d))}`
                  })()}<span className="bd-n">{canDos(s).length ? ` (${(s.packaging_do_checks ?? []).length} check${(s.packaging_do_checks ?? []).length === 1 ? '' : 's'})` : ''}</span></td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <td colSpan={3}>Total</td>
                {cols.map(([k]) => <td key={k} className="num">{total[k].toLocaleString()}</td>)}
                <td className="num">{litres(total).toLocaleString()}</td>
                <td colSpan={2} className="bd-qc" />
                <td className="num bd-qc">{(() => {
                  const d = sessions.flatMap(canDos)
                  return d.length ? `${Math.round(d.reduce((a, x) => a + x, 0) / d.length)} / ${Math.round(Math.max(...d))}` : ''
                })()}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}
    </section>
  )
}

// Last turn's knockout: how much water takes the whole batch down to the recipe's target OG.
function DilutionPrompt({ turns, targetPlato, water, onWater, onCommit, locked }) {
  const target = Number(targetPlato)
  const sorted = [...turns].sort((a, b) => a.run_number - b.run_number)
  const missing = sorted.filter((t) => !(Number(t.ko_flowmeter_l) > 0 && Number(t.whirlpool_gravity) > 0)).map((t) => t.run_number)
  const blend = blendGravity(sorted.map((t) => ({ volumeL: Number(t.ko_flowmeter_l), plato: Number(t.whirlpool_gravity) })))
  const need = blend && target > 0 ? waterForGravity(blend.volumeL, blend.plato, target) : null
  const added = Number(water) || 0
  const after = blend && added ? gravityAfter(blend.volumeL, blend.plato, added) : null
  return (
    <div className="dil-box">
      <div className="dil-title">Dilution to target OG</div>
      {!(target > 0) ? (
        <p>Set a Target OG on the recipe to get a dilution suggestion.</p>
      ) : !blend ? (
        <p>Enter this turn's flowmeter and gravity to see the dilution.</p>
      ) : (
        <>
          <p>
            All turns: <strong>{Math.round(blend.volumeL).toLocaleString()} L at {blend.plato.toFixed(2)} °P</strong> · target {target} °P
            {missing.length > 0 && <span className="dil-warn"> (turn {missing.join(', ')} has no KO volume / gravity yet)</span>}
          </p>
          {need > 0.5 ? (
            <p className="dil-answer">
              Add <strong>{Math.round(need).toLocaleString()} L</strong> of water → {Math.round(blend.volumeL + need).toLocaleString()} L at {target} °P
            </p>
          ) : (
            <p className="dil-answer ok">At or under target ({(blend.plato - target).toFixed(2)} °P): no dilution needed.</p>
          )}
        </>
      )}
      <div className="dil-row">
        <label>Dilution water added (L)
          <input type="number" min="0" value={water ?? ''} onChange={(e) => onWater(e.target.value)} onBlur={(e) => onCommit?.(e.target.value)} disabled={locked} style={{ width: 110 }} />
        </label>
        {!locked && need > 0.5 && <button className="secondary" onClick={() => { onWater(String(Math.round(need))); onCommit?.(String(Math.round(need))) }}>Use {Math.round(need)} L</button>}
        {after != null && <span className="dil-after">→ batch OG {after.toFixed(2)} °P, {Math.round(blend.volumeL + added).toLocaleString()} L</span>}
      </div>
    </div>
  )
}

// Lactic acid (88%) suggestion for one reading against its target.
function ConfirmAcid({ ml, fromPh, toPh, onConfirm }) {
  const [busy, setBusy] = useState(false)
  if (!onConfirm || !(ml > 0)) return null
  return (
    <button className="secondary" style={{ marginLeft: '0.5rem' }} disabled={busy}
      onClick={async () => { setBusy(true); try { await onConfirm(ml, fromPh, toPh) } finally { setBusy(false) } }}>
      {busy ? '…' : 'Confirm pH adjustment'}
    </button>
  )
}

function AcidHint({ label, volumeL, ph, target, perHl, onConfirm }) {
  if (!target || !ph) return null
  const ml = lacticMl(volumeL, ph, target, perHl)
  if (ph <= target) return <p className="acid-hint ok">Mash pH {ph} is at or under the target {target}: no acid needed.</p>
  return (
    <p className="acid-hint">
      {ml == null
        ? `Enter the ${label} volume to see the lactic acid needed to reach pH ${target}.`
        : <>Add about <strong>{Math.round(ml)} mL</strong> lactic acid (88%) to bring the {label} from {ph} to {target} ({Math.round(volumeL).toLocaleString()} L).<ConfirmAcid ml={ml} fromPh={ph} toPh={target} onConfirm={onConfirm} /></>}
    </p>
  )
}

// Knockout pH: what this turn should land on so the whole batch hits the recipe's KO pH,
// given the turns already knocked out, and the lactic acid to get there.
function KoPhPrompt({ runNumber, turnCount, otherRuns, volumeL, turnVolumeL, ph, recipe, perHl, onConfirm }) {
  const lo = recipe?.target_ko_ph_min != null ? Number(recipe.target_ko_ph_min) : null
  const hi = recipe?.target_ko_ph_max != null ? Number(recipe.target_ko_ph_max) : null
  if (lo == null && hi == null) return null
  const batchTarget = lo != null && hi != null ? (lo + hi) / 2 : lo ?? hi
  const done = otherRuns
    .filter((r) => r.knockout_confirmed_at && Number(r.whirlpool_ph) > 0)
    .map((r) => ({ run: r.run_number, volumeL: Number(r.ko_flowmeter_l) || turnVolumeL || 0, ph: Number(r.whirlpool_ph) }))
  const toCome = Math.max(1, turnCount - done.length) // this turn and any after it
  const plan = remainingTurnsPh(done, toCome * (turnVolumeL || volumeL || 0), batchTarget)
  const turnTarget = plan ? Math.round(plan.need * 100) / 100 : batchTarget
  // Acid only when the KO pH is above the recipe's range; then bring it to the target (kept
  // inside the range).
  const inRange = ph && (lo == null || ph >= lo - 1e-9) && (hi == null || ph <= hi + 1e-9)
  const acidTo = Math.min(hi ?? Infinity, Math.max(lo ?? -Infinity, turnTarget))
  const ml = ph && !inRange && hi != null && ph > hi ? lacticMl(volumeL, ph, acidTo, perHl) : null
  return (
    <div className="acid-box">
      <div className="dil-title">KO pH</div>
      <p>
        Recipe range {lo ?? '?'} to {hi ?? '?'}. Acid is only needed if the KO pH is above it.
        {done.length > 0 && plan?.donePh != null ? <> Turn{done.length > 1 ? 's' : ''} {done.map((d) => d.run).join(', ')} knocked out at {plan.donePh.toFixed(2)}.</> : null}
      </p>
      {ph ? (
        inRange
          ? <p className="acid-hint ok">KO pH {ph} is within the recipe's {lo ?? '?'} to {hi ?? '?'}: no acid needed.</p>
          : hi != null && ph > hi
            ? <p className="acid-hint">KO pH {ph} is above the recipe's {lo ?? '?'} to {hi}. Add about <strong>{ml != null ? Math.round(ml) : '?'} mL</strong> lactic acid (88%) to bring this turn to {acidTo.toFixed(2)}{volumeL ? ` (${Math.round(volumeL).toLocaleString()} L)` : ''}.<ConfirmAcid ml={ml} fromPh={ph} toPh={Number(acidTo.toFixed(2))} onConfirm={onConfirm} /></p>
            : <p className="acid-hint"><span className="dil-warn">KO pH {ph} is under the recipe's {lo} to {hi ?? '?'}. Acid won't help; note it for the head brewer.</span></p>
      ) : (
        <p className="stock-muted" style={{ fontSize: '0.85rem' }}>Enter the KO pH to see how much lactic acid to add.</p>
      )}
    </div>
  )
}

// Ends brew day: once every turn is knocked out, moves the batch to Fermenting. Anything on
// the brew sheet not marked added is listed first so nothing is forgotten.
const SECTION_NAMES = { grist: 'Grist', kettle: 'Kettle', whirlpool: 'Whirlpool', fermenter: 'Fermenter' }
const sectionName = (i) => (i.section === 'water' ? `Water (${i.addition_stage ?? 'brew'})` : SECTION_NAMES[i.section] ?? i.section)

// What's out of spec for the whole batch at the end of brew day: the batch OG (turns blended,
// after dilution) more than OG_TOLERANCE off the recipe's target, or the batch KO pH (turns
// blended by volume) outside the recipe's range.
const OG_TOLERANCE = 0.2
// The batch's KO pH: each turn's KO pH weighted by its KO volume (equal if any volume's missing).
function batchKoPh(batch) {
  const turns = (batch.brew_runs ?? []).filter((r) => Number(r.whirlpool_ph) > 0)
  if (!turns.length) return null
  const w = (r) => (turns.every((t) => Number(t.ko_flowmeter_l) > 0) ? Number(r.ko_flowmeter_l) : 1)
  return turns.reduce((a, r) => a + Number(r.whirlpool_ph) * w(r), 0) / turns.reduce((a, r) => a + w(r), 0)
}
function outOfSpec(batch) {
  const recipe = batch.recipes ?? {}
  const out = []
  const og = actualOg(batch)
  const target = Number(recipe.target_og) || null
  if (og != null && target != null && Math.abs(og - target) > OG_TOLERANCE + 1e-9) {
    out.push(`Gravity: batch OG is ${og.toFixed(2)} °P, target ${target} °P (${og > target ? '+' : ''}${(og - target).toFixed(2)}; allowed ±${OG_TOLERANCE}).`)
  }
  const ph = batchKoPh(batch)
  const lo = recipe.target_ko_ph_min != null ? Number(recipe.target_ko_ph_min) : null
  const hi = recipe.target_ko_ph_max != null ? Number(recipe.target_ko_ph_max) : null
  if (ph != null && (lo != null || hi != null)) {
    if ((lo != null && ph < lo - 1e-9) || (hi != null && ph > hi + 1e-9)) out.push(`pH: batch KO pH is ${ph.toFixed(2)}, recipe range ${lo ?? '?'} to ${hi ?? '?'}.`)
  }
  return out
}

function CompleteBrew({ batch, allKnockedOut, onDone }) {
  const [checking, setChecking] = useState(null) // ingredients not yet added, while asking
  const [warning, setWarning] = useState(false)
  const [busy, setBusy] = useState(false)
  const { appUser } = useAuth()
  const spec = allKnockedOut ? outOfSpec(batch) : []
  const done = batch.status !== 'planned' && batch.status !== 'brewing'
  const missing = (batch.brew_runs ?? [])
    .flatMap((r) => (r.brew_run_ingredients ?? []).filter((i) => !i.added_at).map((i) => ({ ...i, turn: r.run_number })))
    .sort((a, b) => a.turn - b.turn || (a.sort_order ?? 0) - (b.sort_order ?? 0))

  async function complete(markAdded) {
    setBusy(true)
    try {
      if (markAdded.length) {
        const now = new Date().toISOString()
        await Promise.all(markAdded.map((i) => updateBrewRunIngredient(i.id, { added_at: now })))
      }
      await upsertBatch({ id: batch.id, status: 'fermenting' })
      setChecking(null)
      onDone()
    } finally {
      setBusy(false)
    }
  }

  const proceed = () => (missing.length ? setChecking(missing) : complete([]))
  if (done) return <p className="brew-complete-done">✓ Brew complete · now {statusLabel(batch.status)}</p>
  return (
    <div className="brew-complete">
      {spec.length > 0 && (
        <div className="spec-warn">
          <strong>⚠ Out of spec</strong>
          <ul>{spec.map((t) => <li key={t}>{t}</li>)}</ul>
        </div>
      )}
      <button onClick={() => (spec.length ? setWarning(true) : proceed())} disabled={!allKnockedOut || busy}>
        {busy ? 'Completing…' : 'Complete brew'}
      </button>
      {!allKnockedOut && <span className="stock-muted">Available once every turn's Knockout is confirmed.</span>}

      {warning && (
        <div className="sc-overlay" onClick={() => setWarning(false)}>
          <div className="sc-dialog spec-dialog" style={{ maxWidth: 560 }} onClick={(e) => e.stopPropagation()}>
            <h2 style={{ marginTop: 0 }}>⚠ This batch is out of spec</h2>
            <ul className="spec-list">{spec.map((t) => <li key={t}>{t}</li>)}</ul>
            <p>Fix it now if you can (dilution water, acid) or let the head brewer know before completing.</p>
            <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
              <button className="secondary" onClick={() => setWarning(false)}>Go back and fix</button>
              <button className="danger" disabled={busy} onClick={async () => {
                // Admins get told whenever a batch is completed out of spec.
                try { await raiseAdminAlert({ kind: 'out_of_spec', batchId: batch.id, by: appUser?.name, message: `#${batch.batch_number} ${batch.beer_style ?? ''} completed out of spec. ${spec.join(' ')}` }) } catch { /* don't block brew day */ }
                setWarning(false); proceed()
              }}>Complete anyway</button>
            </div>
          </div>
        </div>
      )}

      {checking && (
        <div className="sc-overlay" onClick={() => setChecking(null)}>
          <div className="sc-dialog" style={{ maxWidth: 560 }} onClick={(e) => e.stopPropagation()}>
            <h3 style={{ marginTop: 0 }}>Not marked as added</h3>
            <p style={{ marginTop: 0 }}>These haven't been ticked off on the brew sheet. Have they gone into the brew?</p>
            <ul className="brew-missing">
              {checking.map((i) => (
                <li key={i.id}>
                  <strong>{i.item_name}</strong> <span>Turn {i.turn} · {sectionName(i)}{i.actual_qty != null ? ` · ${formatQty(i.actual_qty)}` : ''}</span>
                </li>
              ))}
            </ul>
            <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
              <button onClick={() => complete(checking)} disabled={busy}>{busy ? 'Completing…' : 'Yes, they’re all in: complete brew'}</button>
              <button className="secondary" onClick={() => setChecking(null)} disabled={busy}>Go back</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
