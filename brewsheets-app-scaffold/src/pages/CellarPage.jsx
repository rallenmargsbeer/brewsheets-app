import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { listTanks, listIngredients, listBatchesInTanks, listBarrelled, upsertBatch, upsertFermentationReading, updateFermentationReading, listRecipes } from '../lib/api'
import { splitBeer, listSplits, litresNow } from '../lib/splitBeer'
import { tankLabel, statusLabel, CELLAR_STATUSES } from '../lib/tanks'
import AddToTank from '../components/AddToTank.jsx'
import TankDay from '../components/TankDay.jsx'
import { loadDay } from '../lib/dayTasks'
import { isScheduleEditor } from '../lib/schedule'
import BeerDot, { useBeerColour } from '../components/BeerDot.jsx'
import AbvFlag from '../components/AbvFlag.jsx'
import YeastBank, { HarvestForm } from '../components/YeastBank.jsx'
import { abvCheck, actualFg, actualOg, dawLitres, dawAim, koLitres } from '../lib/batchFigures'
import { BatchGravityChart } from '../components/FermentationSection.jsx'
import VolumeChangeForm, { VolumeChangeList } from '../components/VolumeChanges.jsx'

const today = () => new Date().toLocaleDateString('en-CA') // yyyy-mm-dd, local time

// Whole days from a yyyy-mm-dd date to today (brew day = Day 0).
function daysSince(date) {
  if (!date) return null
  return Math.round((Date.parse(today()) - Date.parse(date)) / 86400000)
}

// In a BBT the clock restarts at the transfer; in an FV it runs from brew day.
const daysInTank = (batch, tank) =>
  daysSince(tank.tank_type === 'BBT' && batch.bbt_transfer_date ? batch.bbt_transfer_date : batch.date_brewed)

function TankTile({ tank, batch, day, onClick }) {
  const colour = useBeerColour(batch?.beer_style)
  const days = batch ? daysInTank(batch, tank) : null
  // Today's first job for the tile: scheduled, else the template's suggestion.
  const next = day ? [...day.scheduled.filter((t) => !t.done), ...day.fromTemplate][0] : null
  const alert = day?.advice.find((a) => a.level !== 'info')
  return (
    <button
      className="secondary"
      onClick={onClick}
      style={{ textAlign: 'left', padding: '0.9rem 1rem', minHeight: 175, display: 'flex', flexDirection: 'column', gap: 4, fontWeight: 400, ...(colour ? { borderLeft: `5px solid ${colour.bg}` } : {}) }}
    >
      <span style={{ display: 'flex', justifyContent: 'space-between', width: '100%', alignItems: 'baseline' }}>
        <strong style={{ fontSize: '1.15rem' }}>{tankLabel(tank.name)}</strong>
        <small style={{ color: 'var(--ink2)' }}>
          {tank.capacity_l != null ? `${Number(tank.capacity_l).toLocaleString()} L` : ''}
        </small>
      </span>
      {batch ? (
        <>
          <span style={{ fontWeight: 600, fontSize: '1.05rem' }}><BeerDot name={batch.beer_style} />{batch.beer_style}</span>
          <span style={{ color: 'var(--ink2)' }}>#{batch.batch_number}{days != null ? ` · Day ${days}` : ''}</span>
          <span className={'pill pill-' + batch.status} style={{ alignSelf: 'flex-start' }}>{statusLabel(batch.status)}</span>
          <TileReading batch={batch} />
        </>
      ) : (
        <span style={{ color: 'var(--ink2)' }}>Empty</span>
      )}
      {next && <span className="tile-task">Today: {next.text}</span>}
      {alert && <span className={`tile-alert ${alert.level}`}>{alert.label ?? (alert.level === 'warn' ? 'Check gravity' : alert.level === 'go' ? 'At FG' : 'Near FG')}</span>}
    </button>
  )
}

// Latest gravity and the ABV it gives (green within excise range of target, red outside).
function TileReading({ batch }) {
  if (batch.status === 'brewing') return <span className="tile-reading muted">Being brewed into this tank</span>
  const fg = actualFg(batch)
  if (!fg) return <span className="tile-reading muted">No gravity yet</span>
  const c = abvCheck(batch)
  return (
    <span className="tile-reading">
      <span><b>{fg.plato.toFixed(1)}</b> °P</span>
      {c.abv != null && <span className={'tile-abv' + (c.ok === true ? ' ok' : c.ok === false ? ' bad' : '')}>{c.abv.toFixed(2)}% ABV</span>}
      {c.target != null && <span className="tile-target">target {Number(c.target).toFixed(1)}%</span>}
    </span>
  )
}

function ReadingForm({ batch, onSaved }) {
  const blank = { gravity_plato: '', temp_panel: '', ph: '', notes: '', initials: '' }
  const [r, setR] = useState(blank)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(null)
  const set = (k) => (e) => setR({ ...r, [k]: e.target.value })
  const num = (v) => (v === '' ? null : Number(v))

  async function save() {
    setSaving(true)
    setError(null)
    try {
      // Temperature is often taken separately from gravity and pH: if today's latest reading
      // is blank in every field entered now, fill those in on it instead of starting a new row.
      const entered = ['gravity_plato', 'temp_panel', 'ph'].filter((k) => r[k] !== '')
      const latest = (batch.fermentation_readings ?? []).filter((x) => x.reading_date === today() && x.id)
        .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))[0]
      if (latest && entered.length && entered.every((k) => latest[k] == null)) {
        await updateFermentationReading(latest.id, {
          ...Object.fromEntries(entered.map((k) => [k, num(r[k])])),
          ...(r.notes ? { notes: [latest.notes, r.notes].filter(Boolean).join('; ') } : {}),
          ...(r.initials && !latest.initials ? { initials: r.initials } : {}),
        })
      } else await upsertFermentationReading({
        batch_id: batch.id,
        reading_date: today(),
        fermentation_day: daysSince(batch.date_brewed),
        gravity_plato: num(r.gravity_plato),
        temp_panel: num(r.temp_panel),
        ph: num(r.ph),
        notes: r.notes || null,
        initials: r.initials || null,
      })
      setR(blank)
      onSaved('Reading saved')
    } catch (e) {
      setError(e.message)
    } finally {
      setSaving(false)
    }
  }

  const field = { display: 'flex', flexDirection: 'column', gap: 2, flex: '1 1 90px' }
  return (
    <div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>
        <label style={field}>Gravity (°P)<input type="number" inputMode="decimal" step="0.1" value={r.gravity_plato} onChange={set('gravity_plato')} /></label>
        <label style={field}>Temp (°C)<input type="number" inputMode="decimal" step="0.1" value={r.temp_panel} onChange={set('temp_panel')} /></label>
        <label style={field}>pH<input type="number" inputMode="decimal" step="0.01" value={r.ph} onChange={set('ph')} /></label>
        <label style={field}>Initials<input value={r.initials} onChange={set('initials')} /></label>
      </div>
      <label style={{ display: 'flex', flexDirection: 'column', gap: 2, marginTop: '0.5rem' }}>
        Notes<input value={r.notes} onChange={set('notes')} placeholder="e.g. DH#1 added" />
      </label>
      {error && <p style={{ color: 'crimson' }}>{error}</p>}
      <button onClick={save} disabled={saving} style={{ marginTop: '0.5rem' }}>{saving ? '…' : 'Save reading'}</button>
    </div>
  )
}

// DAW to bring the beer down to target ABV: an estimate from the knockout volume until the
// filtered litres are entered, then the exact amount.
function DawNote({ check: c, batch, litres }) {
  const check = { ...c, abv: c.rawAbv ?? c.abv }
  if (check.abv == null || check.target == null) return null
  const aim = dawAim(check.target).toFixed(1)
  if (check.abv <= dawAim(check.target)) return null
  const L = Number(litres)
  if (L > 0) {
    const daw = dawLitres(L, check.abv, check.target)
    return <p className="daw-note exact">Add <b>{Math.round(daw).toLocaleString()} L of DAW</b> to {L.toLocaleString()} L at {check.abv.toFixed(2)}% for {aim}% ({Math.round(L + daw).toLocaleString()} L in the BBT).</p>
  }
  const ko = koLitres(batch)
  if (!ko) return <p className="daw-note">ABV {check.abv.toFixed(2)}% is over {aim}% (target {check.target}% + 0.2%). Enter the litres to BBT for the DAW needed.</p>
  return <p className="daw-note">Make about <b>{Math.ceil(dawLitres(ko, check.abv, check.target) / 10) * 10} L of DAW</b>: enough to bring up to {Math.round(ko).toLocaleString()} L (the knockout volume) from {check.abv.toFixed(2)}% to {aim}% (target {check.target}% + 0.2%). The exact amount shows once the filtered litres are entered.</p>
}

// Out of the fermenter: to an empty BBT, or (from a fermenter) into barrels. Barrelled beer comes
// back through here to a BBT.
// fromBbt: beer already in a bright tank, so the only move is into barrels.
function TransferForm({ batch, bbts, onSaved, fromBbt = false }) {
  const [bbtId, setBbtId] = useState(fromBbt ? 'barrels' : '')
  const [litres, setLitres] = useState('')
  const [barrels, setBarrels] = useState('')
  const fromBarrels = batch.status === 'barrelled'
  const toBarrels = bbtId === 'barrels'
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(null)
  // From a bright tank: what's in it, so part of it can go to barrels as its own (split) batch.
  const [inTank, setInTank] = useState('')
  const [splitName, setSplitName] = useState(`${batch.beer_style ?? ''} (barrel)`.trim())
  useEffect(() => {
    if (!fromBbt) return
    listSplits(batch.id).then((sp) => {
      const start = (Number(batch.fv_to_bbt_l) || 0) + (Number(batch.daw_added_l) || 0)
      const now = start - sp.reduce((a, x) => a + (Number(x.split_l) || 0), 0)
      if (now > 0) setInTank(String(Math.round(now)))
    }).catch(() => {})
  }, [fromBbt, batch.id])
  const partial = fromBbt && Number(litres) > 0 && Number(inTank) > Number(litres)

  const check = abvCheck(batch)
  async function save() {
    // Over target is fixed with DAW; under target can't be, so confirm first.
    if (!fromBbt && check.ok === false && check.diff < 0 && !window.confirm(`ABV ${check.abv.toFixed(2)}% is under the excise range (${check.target}% ± 0.2%), and DAW can't raise it. Transfer to filter anyway?`)) return
    setSaving(true)
    setError(null)
    if (toBarrels && partial) {
      // Only part of the bright tank: the barrelled beer becomes its own batch, the rest stays.
      try {
        const child = await splitBeer({ parent: batch, litres, tankLitres: inTank, beerName: splitName, recipeId: null, dest: { kind: 'barrels', count: barrels } })
        onSaved(`${Number(litres).toLocaleString()} L into ${barrels} barrel${Number(barrels) === 1 ? '' : 's'} as #${child.batch_number} ${child.beer_style}. #${batch.batch_number} stays in the tank.`)
      } catch (e) { setError(e.message); setSaving(false) }
      return
    }
    if (toBarrels) {
      try {
        await upsertBatch({ id: batch.id, tank_id: null, status: 'barrelled', barrel_date: today(), barrel_l: litres === '' ? null : Number(litres), barrel_count: barrels === '' ? null : Number(barrels) })
        onSaved(`Into barrels: ${barrels} barrel${Number(barrels) === 1 ? '' : 's'}${litres ? `, ${Number(litres).toLocaleString()} L` : ''}. The ${fromBbt ? 'bright tank' : 'fermenter'} is free.`)
      } catch (e) { setError(e.message); setSaving(false) }
      return
    }
    try {
      await upsertBatch({
        id: batch.id,
        tank_id: bbtId,
        status: 'conditioning',
        bbt_transfer_date: today(),
        fv_to_bbt_l: litres === '' ? null : Number(litres),
      })
      const daw = dawLitres(Number(litres), check.abv, check.target)
      onSaved(`Transferred to ${tankLabel(bbts.find((t) => t.id === bbtId)?.name)}` + (daw ? `. Add ${Math.round(daw).toLocaleString()} L of DAW to bring ${check.abv.toFixed(2)}% down to ${dawAim(check.target).toFixed(1)}%.` : ''))
    } catch (e) {
      setError(e.message)
      setSaving(false)
    }
  }

  if (bbts.length === 0 && fromBarrels) return <><AbvFlag check={check} compact /><p style={{ color: 'var(--ink2)', margin: 0 }}>No empty BBT right now.</p></>
  return (
    <div>
      <AbvFlag check={check} compact />
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>
        {bbts.map((t) => (
          <button key={t.id} className={bbtId === t.id ? '' : 'secondary'} onClick={() => setBbtId(t.id)}>
            {tankLabel(t.name)}
          </button>
        ))}
        {!fromBarrels && <button className={toBarrels ? '' : 'secondary'} onClick={() => setBbtId('barrels')}>Barrels</button>}
      </div>
      {bbts.length === 0 && !fromBarrels && !fromBbt && <p style={{ color: 'var(--ink2)', margin: '0.4rem 0 0' }}>No empty BBT right now.</p>}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', marginTop: '0.5rem' }}>
        {toBarrels && (
          <label style={{ display: 'flex', flexDirection: 'column', gap: 2, maxWidth: 140 }}>
            Barrels<input type="number" inputMode="numeric" min="1" value={barrels} onChange={(e) => setBarrels(e.target.value)} />
          </label>
        )}
        <label style={{ display: 'flex', flexDirection: 'column', gap: 2, maxWidth: 200 }}>
          {toBarrels ? 'Litres into barrels' : fromBarrels ? 'Litres from barrels to BBT' : 'Litres to BBT'}<input type="number" inputMode="numeric" value={litres} onChange={(e) => setLitres(e.target.value)} />
        </label>
        {fromBbt && (
          <label style={{ display: 'flex', flexDirection: 'column', gap: 2, maxWidth: 160 }}>
            Litres in the tank now<input type="number" inputMode="numeric" value={inTank} onChange={(e) => setInTank(e.target.value)} />
          </label>
        )}
      </div>
      {partial && (
        <label style={{ display: 'flex', flexDirection: 'column', gap: 2, marginTop: '0.5rem' }}>
          Only part of the tank: the barrelled beer becomes its own batch (next number), linked to #{batch.batch_number}. Its name
          <input value={splitName} onChange={(e) => setSplitName(e.target.value)} />
        </label>
      )}
      {!toBarrels && <DawNote check={check} batch={batch} litres={litres} />}
      {error && <p style={{ color: 'crimson' }}>{error}</p>}
      <button onClick={save} disabled={!bbtId || saving || (toBarrels && !(Number(barrels) > 0)) || (partial && !splitName.trim())} style={{ marginTop: '0.5rem' }}>{saving ? '…' : partial ? 'Split into barrels' : toBarrels ? 'Into barrels' : 'Transfer'}</button>
    </div>
  )
}

// Split part of this beer off into a new beer (its own batch, the next number) in another FV, a
// BBT or barrels, e.g. to add different ingredients. Additions still to go in are shared by volume.
function SplitForm({ batch, fvs, bbts, onSaved }) {
  const [open, setOpen] = useState(false)
  const [recipes, setRecipes] = useState([])
  const [splits, setSplits] = useState([])
  const [tankL, setTankL] = useState('')
  const [litres, setLitres] = useState('')
  const [name, setName] = useState('')
  const [recipeId, setRecipeId] = useState('')
  const [dest, setDest] = useState('')
  const [barrels, setBarrels] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(null)
  useEffect(() => {
    if (!open) return
    listRecipes().then((r) => setRecipes(r.filter((x) => x.is_active !== false && !x.is_rtd))).catch(() => {})
    listSplits(batch.id).then((s) => { setSplits(s); const now = litresNow(batch, s); if (now) setTankL(String(Math.round(now))) }).catch(() => {})
  }, [open, batch.id])

  if (!open) return <button className="secondary" onClick={() => setOpen(true)}>Split off a new beer…</button>
  const tank = [...fvs, ...bbts].find((t) => t.id === dest)
  async function save() {
    setSaving(true); setError(null)
    try {
      const child = await splitBeer({
        parent: batch, litres, tankLitres: tankL, beerName: name, recipeId: recipeId || null,
        dest: dest === 'barrels' ? { kind: 'barrels', count: barrels } : { kind: 'tank', tank },
      })
      onSaved(`Split ${Number(litres).toLocaleString()} L off to #${child.batch_number} ${child.beer_style}${dest === 'barrels' ? ' in barrels' : ` in ${tankLabel(tank.name)}`}. Its additions are on its Cellar tab.`)
    } catch (e) { setError(e.message); setSaving(false) }
  }
  const lbl = { display: 'flex', flexDirection: 'column', gap: 2 }
  return (
    <div>
      {splits.length > 0 && <p style={{ color: 'var(--ink2)', margin: '0 0 0.4rem' }}>Already split off: {splits.map((s) => `#${s.batch_number} ${s.beer_style} (${Number(s.split_l).toLocaleString()} L)`).join(', ')}</p>}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>
        <label style={{ ...lbl, maxWidth: 160 }}>Litres in the tank now<input type="number" inputMode="numeric" value={tankL} onChange={(e) => setTankL(e.target.value)} /></label>
        <label style={{ ...lbl, maxWidth: 160 }}>Litres to split off<input type="number" inputMode="numeric" value={litres} onChange={(e) => setLitres(e.target.value)} /></label>
      </div>
      <label style={{ ...lbl, marginTop: '0.5rem' }}>New beer's name<input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Raspberry Kolsch" /></label>
      <label style={{ ...lbl, marginTop: '0.5rem' }}>Recipe
        <select value={recipeId} onChange={(e) => setRecipeId(e.target.value)}>
          <option value="">Same as #{batch.batch_number} (its remaining additions are shared)</option>
          {recipes.filter((r) => r.id !== batch.recipe_id).map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
        </select>
      </label>
      <div style={{ marginTop: '0.5rem' }}>Into</div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>
        {[...fvs, ...bbts].map((t) => <button key={t.id} className={dest === t.id ? '' : 'secondary'} onClick={() => setDest(t.id)}>{tankLabel(t.name)}</button>)}
        <button className={dest === 'barrels' ? '' : 'secondary'} onClick={() => setDest('barrels')}>Barrels</button>
      </div>
      {fvs.length + bbts.length === 0 && <p style={{ color: 'var(--ink2)', margin: '0.4rem 0 0' }}>No empty tank right now; barrels only.</p>}
      {dest === 'barrels' && <label style={{ ...lbl, maxWidth: 140, marginTop: '0.5rem' }}>Barrels<input type="number" inputMode="numeric" min="1" value={barrels} onChange={(e) => setBarrels(e.target.value)} /></label>}
      <p style={{ color: 'var(--ink2)', fontSize: '0.85rem', margin: '0.5rem 0 0' }}>
        The new beer gets the next batch number, this beer's OG, readings and cellar steps so far, and {recipeId ? "its recipe's additions" : 'its share of the additions still to go in'}. Add its extra ingredients from its own tank. This beer keeps {tankL && Number(litres) > 0 ? `${Math.max(0, Number(tankL) - Number(litres)).toLocaleString()} L and ` : ''}its share of the additions.
      </p>
      {error && <p style={{ color: 'crimson' }}>{error}</p>}
      <div style={{ display: 'flex', gap: '0.5rem', marginTop: '0.5rem' }}>
        <button onClick={save} disabled={saving || !dest || !(Number(litres) > 0) || !name.trim() || (dest === 'barrels' && !(Number(barrels) > 0))}>{saving ? '…' : 'Split off'}</button>
        <button className="secondary" onClick={() => setOpen(false)} disabled={saving}>Cancel</button>
      </div>
    </div>
  )
}

function TankPanel({ tank, batch, day, editor, emptyBbts, emptyFvs = [], ingredients, cellarBatches = [], onClose, onChanged }) {
  const [msg, setMsg] = useState(null)

  function done(text) {
    setMsg(text)
    onChanged()
  }

  const section = { borderTop: '1px solid var(--line)', paddingTop: '0.75rem', marginTop: '0.75rem' }
  return (
    <div
      onClick={onClose}
      style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.35)', display: 'flex', justifyContent: 'center', alignItems: 'flex-start', padding: '2rem 16px', overflowY: 'auto', zIndex: 1000 }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{ background: 'var(--surface, #fff)', borderRadius: 8, padding: '1rem', width: '100%', maxWidth: 520 }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <h3 style={{ margin: 0 }}>
            {tankLabel(tank.name)}
            {batch && ` · ${batch.beer_style} #${batch.batch_number}`}
          </h3>
          <button className="secondary" onClick={onClose} aria-label="Close">✕</button>
        </div>
        {msg && <p style={{ color: '#1a7a1a', marginBottom: 0 }}>{msg}</p>}

        {day && (
          <div style={{ marginTop: '0.75rem' }}>
            <h4 style={{ margin: '0 0 0.4rem' }}>Today</h4>
            <TankDay day={day} editor={editor} onChanged={onChanged} />
          </div>
        )}

        {!batch ? (
          <p style={{ color: 'var(--ink2)' }}>This tank is empty. Start a brew from the Brew Day tab to fill it.</p>
        ) : (
          <>
            <p style={{ color: 'var(--ink2)', margin: '0.5rem 0 0' }}>
              Day {daysInTank(batch, tank)} · <span className={'pill pill-' + batch.status}>{statusLabel(batch.status)}</span> ·{' '}
              <Link to={`/batches/${batch.id}`}>Open batch sheet</Link>
            </p>

            <div style={section}>
              <h4 style={{ margin: '0 0 0.5rem' }}>Log a reading</h4>
              <ReadingForm batch={batch} onSaved={done} />
            </div>

            <div style={section}>
              <h4 style={{ margin: '0 0 0.5rem' }}>Add to tank</h4>
              <AddToTank batch={batch} ingredients={ingredients} />
            </div>

            {['fermenting', 'chilling', 'conditioning'].includes(batch.status) && (
              <div style={section}>
                <h4 style={{ margin: '0 0 0.5rem' }}>Dump or blend in beer</h4>
                <VolumeChangeList batch={batch} editable onChanged={onChanged} />
                <VolumeChangeForm batch={batch} cellarBatches={cellarBatches} onSaved={done} />
              </div>
            )}

            {tank.tank_type !== 'BBT' && ['fermenting', 'chilling', 'conditioning'].includes(batch.status) && (
              <div style={section}>
                <h4 style={{ margin: '0 0 0.5rem' }}>Harvest yeast</h4>
                <HarvestForm batch={batch} ingredients={ingredients} onSaved={done} />
              </div>
            )}

            {tank.tank_type === 'BBT' && batch.status === 'conditioning' && (
              <div style={section}>
                <h4 style={{ margin: '0 0 0.5rem' }}>Transfer to barrels</h4>
                <TransferForm batch={batch} bbts={[]} fromBbt onSaved={(t) => { onClose(); done(t) }} />
              </div>
            )}

            {tank.tank_type !== 'BBT' && ['fermenting', 'chilling', 'conditioning'].includes(batch.status) && (
              <div style={section}>
                <h4 style={{ margin: '0 0 0.5rem' }}>Split off a new beer</h4>
                <SplitForm batch={batch} fvs={emptyFvs.filter((t) => t.id !== tank.id)} bbts={emptyBbts} onSaved={(t) => { onClose(); done(t) }} />
              </div>
            )}

            {tank.tank_type !== 'BBT' && batch.status !== 'brewing' && (
              <div style={section}>
                <h4 style={{ margin: '0 0 0.5rem' }}>Transfer to BBT or barrels</h4>
                <TransferForm batch={batch} bbts={emptyBbts} onSaved={(t) => { onClose(); done(t) }} />
              </div>
            )}
          </>
        )}
      </div>
    </div>
  )
}

// Natural order so FV2 sorts before FV10 and "BT 1" before "BT 2".
const byName = (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true })

// Beer ageing in barrels (out of the fermenter, not yet in a BBT), with the move back to a BBT.
function BarrelSection({ batches, emptyBbts, onChanged }) {
  const [open, setOpen] = useState(null)
  const [msg, setMsg] = useState(null)
  if (!batches.length && !msg) return null
  const fmt = (d) => (d ? new Date(`${d}T00:00:00`).toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' }) : '')
  return (
    <>
      <h3 style={{ marginTop: '1.5rem' }}>In barrels</h3>
      {msg && <p style={{ color: '#1a7a1a', margin: '0 0 0.5rem' }}>{msg}</p>}
      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
        {batches.map((b) => (
          <div key={b.id} className="stock-card" style={{ padding: '0.7rem 0.9rem' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'baseline' }}>
              <div>
                <BeerDot name={b.beer_style} /> <Link to={`/batches/${b.id}`}><strong>{b.beer_style} #{b.batch_number}</strong></Link>
                <span className="stock-muted"> · {b.barrel_count ?? '?'} barrel{b.barrel_count === 1 ? '' : 's'}{b.barrel_l ? ` · ${Number(b.barrel_l).toLocaleString()} L` : ''} · in since {fmt(b.barrel_date)} ({daysSince(b.barrel_date)} days)</span>
              </div>
              <button className="secondary" onClick={() => setOpen(open === b.id ? null : b.id)}>{open === b.id ? 'Cancel' : 'Transfer to BBT'}</button>
            </div>
            {open === b.id && (
              <div style={{ marginTop: '0.6rem' }}>
                <TransferForm batch={b} bbts={emptyBbts} onSaved={(t) => { setOpen(null); setMsg(t); onChanged() }} />
              </div>
            )}
          </div>
        ))}
      </div>
    </>
  )
}

// Every actively fermenting beer's gravity chart at once, oldest brew first.
function FermentationGraphs({ batches, tanks }) {
  const fermenting = batches
    .filter((b) => b.status === 'fermenting' && tanks.find((t) => t.id === b.tank_id)?.tank_type !== 'BBT')
    .sort((a, b) => (a.date_brewed ?? '').localeCompare(b.date_brewed ?? ''))
  if (!fermenting.length) return <p className="stock-muted">Nothing fermenting right now.</p>
  return (
    <div className="ferm-graphs">
      {fermenting.map((b) => {
        const tank = tanks.find((t) => t.id === b.tank_id)
        const last = [...(b.fermentation_readings ?? [])].filter((r) => r.gravity_plato != null)
          .sort((x, y) => (x.reading_date ?? '').localeCompare(y.reading_date ?? '') || (x.created_at ?? '').localeCompare(y.created_at ?? '')).pop()
        const fg = b.recipes?.target_fg != null ? Number(b.recipes.target_fg) : null
        return (
          <div key={b.id} className="ferm-graph">
            <div className="ferm-graph-head">
              <div>
                <strong><BeerDot name={b.beer_style} />{b.beer_style} #{b.batch_number}</strong>
                <span className="stock-muted"> · {tankLabel(tank?.name)} · day {daysInTank(b, tank)}</span>
              </div>
              <Link to={`/batches/${b.id}?view=fermentation`} style={{ fontSize: '0.85rem' }}>Batch sheet →</Link>
            </div>
            <div className="stock-muted" style={{ fontSize: '0.85rem' }}>
              {last ? `Latest ${Number(last.gravity_plato).toFixed(1)} °P (${new Date(`${last.reading_date}T00:00:00`).toLocaleDateString('en-AU', { day: 'numeric', month: 'short' })})` : 'No readings yet'}{fg != null ? ` · target FG ${fg} °P` : ''}
            </div>
            <BatchGravityChart batch={b} og={actualOg(b)} />
          </div>
        )
      })}
    </div>
  )
}

export default function CellarPage() {
  const [params, setParams] = useSearchParams()
  const view = params.get('view') === 'graphs' ? 'graphs' : 'tanks'
  const [tanks, setTanks] = useState([])
  const [batches, setBatches] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [openTankId, setOpenTankId] = useState(null)
  const [ingredients, setIngredients] = useState([])
  const [days, setDays] = useState(null)
  const [editor, setEditor] = useState(false)
  const [refreshKey, setRefreshKey] = useState(0)
  const [barrelled, setBarrelled] = useState([])
  useEffect(() => { isScheduleEditor().then(setEditor) }, [])
  useEffect(() => {
    listIngredients().then(setIngredients).catch((e) => setError(e.message))
  }, [])

  function refresh() {
    setRefreshKey((k) => k + 1)
    Promise.all([listTanks(), listBatchesInTanks(['brewing', ...CELLAR_STATUSES]), listBarrelled()])
      .then(([t, b, br]) => {
        setTanks(t)
        setBatches(b)
        setBarrelled(br)
      })
      .catch((e) => setError(e.message))
      .finally(() => setLoading(false))
    // Today's tasks per tank (schedule, template suggestion, gravity).
    loadDay(today()).then((d) => setDays(Object.fromEntries(d.tanks.map((x) => [x.tank.id, x])))).catch(() => setDays(null))
  }

  useEffect(refresh, [])

  // Newest batch wins if a tank somehow has more than one unfinished batch.
  const batchIn = (tank) => batches.find((b) => b.tank_id === tank.id)
  const active = tanks.filter((t) => t.is_active !== false)
  const fvs = active.filter((t) => t.tank_type !== 'BBT').sort(byName)
  const bbts = active.filter((t) => t.tank_type === 'BBT').sort(byName)
  const openTank = tanks.find((t) => t.id === openTankId)

  const grid = { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))', gap: '0.75rem' }
  return (
    <div>
      <h1>Cellar</h1>
      <div className="sub-tabs">
        <button className={view === 'tanks' ? '' : 'secondary'} onClick={() => setParams({}, { replace: true })}>Tanks</button>
        <button className={view === 'graphs' ? '' : 'secondary'} onClick={() => setParams({ view: 'graphs' }, { replace: true })}>Fermentation graphs</button>
      </div>
      {view === 'tanks' && <p style={{ color: 'var(--ink2)' }}>Tap a tank for today’s tasks, to log a reading, add dry hops or transfer to a BBT. <Link to="/today">Everything on today →</Link></p>}
      {error && <p style={{ color: 'crimson' }}>{error}</p>}
      {loading ? (
        <p>Loading…</p>
      ) : view === 'graphs' ? (
        <FermentationGraphs batches={batches} tanks={tanks} />
      ) : (
        <>
          <h3>Fermenters</h3>
          <div style={{ ...grid, gridTemplateColumns: 'repeat(auto-fill, minmax(230px, 1fr))', gap: '1rem' }}>
            {fvs.map((t) => <TankTile key={t.id} tank={t} batch={batchIn(t)} day={days?.[t.id]} onClick={() => setOpenTankId(t.id)} />)}
          </div>
          {bbts.length > 0 && (
            <>
              <h3 style={{ marginTop: '1.5rem' }}>Bright tanks</h3>
              <div style={grid}>
                {bbts.map((t) => <TankTile key={t.id} tank={t} batch={batchIn(t)} day={days?.[t.id]} onClick={() => setOpenTankId(t.id)} />)}
              </div>
            </>
          )}
          <BarrelSection batches={barrelled} emptyBbts={bbts.filter((t) => !batchIn(t))} onChanged={refresh} />
          <YeastBank refreshKey={refreshKey} />
        </>
      )}

      {openTank && (
        <TankPanel
          ingredients={ingredients}
          tank={openTank}
          batch={batchIn(openTank)}
          day={days?.[openTank.id]}
          editor={editor}
          emptyBbts={bbts.filter((t) => !batchIn(t))}
          emptyFvs={fvs.filter((t) => !batchIn(t))}
          cellarBatches={batches}
          onClose={() => setOpenTankId(null)}
          onChanged={refresh}
        />
      )}

    </div>
  )
}
