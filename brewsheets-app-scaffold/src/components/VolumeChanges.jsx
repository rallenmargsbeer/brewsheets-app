// Dump beer from a batch, or blend other beer into it (from another batch in the cellar, or from
// packaged stock such as kegs). Litres and ABV follow (batchFigures: beerLitres, abvCheck).
import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { supabase } from '../supabaseClient'
import { abvCheck, beerLitres, volumeChanges } from '../lib/batchFigures'
import { tankLabel } from '../lib/tanks'

const today = () => new Date().toLocaleDateString('en-CA')
const fmtL = (v) => `${Math.round(Number(v)).toLocaleString()} L`
const fmtDate = (d) => (d ? new Date(`${d}T00:00:00`).toLocaleDateString('en-AU', { day: 'numeric', month: 'short' }) : '')
const stageOf = (b) => (b?.tanks?.tank_type === 'BBT' || (b?.fv_to_bbt_l != null && b?.status !== 'barrelled') ? 'bt' : 'fv')

// One line per dump or blend, for the tank panel and the batch sheet.
export function VolumeChangeList({ batch, onChanged, editable = false }) {
  const rows = volumeChanges(batch)
  if (!rows.length) return null
  async function remove(r) {
    if (!window.confirm('Remove this entry?')) return
    const { error } = await supabase.from('batch_volume_changes').delete().eq('id', r.id)
    if (error) window.alert(error.message)
    else onChanged?.()
  }
  return (
    <ul style={{ margin: '0 0 0.5rem', paddingLeft: '1.1rem' }}>
      {rows.map((r) => (
        <li key={r.id + r.kind}>
          {fmtDate(r.change_date)}: {r.kind === 'dump' ? `dumped ${fmtL(r.litres)}`
            : r.kind === 'blend_out' ? <>{fmtL(r.litres)} blended into <BatchLink id={r.batch_id} /></>
            : <>blended in {fmtL(r.litres)} {r.from_batch_id ? <>of <BatchLink id={r.from_batch_id} /></> : r.from_text ? `of ${r.from_text}` : ''}{r.abv_pct != null ? ` at ${Number(r.abv_pct)}%` : ''}</>}
          {r.here === 'bt' ? ' (in the BT)' : ' (in the FV)'}
          {r.notes ? `. ${r.notes}` : ''}
          {editable && r.kind !== 'blend_out' && <button className="secondary" style={{ marginLeft: 6, fontSize: '0.75rem', padding: '0 6px' }} onClick={() => remove(r)}>remove</button>}
        </li>
      ))}
    </ul>
  )
}

// Batch number for a linked batch, loaded on demand.
function BatchLink({ id }) {
  const [b, setB] = useState(null)
  useEffect(() => {
    if (id) supabase.from('batches').select('id, batch_number, beer_style').eq('id', id).maybeSingle().then(({ data }) => setB(data))
  }, [id])
  return b ? <Link to={`/batches/${b.id}`}>#{b.batch_number} {b.beer_style}</Link> : <span>another batch</span>
}

export default function VolumeChangeForm({ batch, cellarBatches = [], onSaved }) {
  const [kind, setKind] = useState(null)
  const [litres, setLitres] = useState('')
  const [date, setDate] = useState(today())
  const [from, setFrom] = useState('') // a batch id, or 'stock'
  const [fromText, setFromText] = useState('')
  const [abv, setAbv] = useState('')
  const [notes, setNotes] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(null)
  const others = cellarBatches.filter((b) => b.id !== batch.id)
  const src = others.find((b) => b.id === from)
  const nowL = beerLitres(batch)

  function pickFrom(v) {
    setFrom(v)
    const b = others.find((x) => x.id === v)
    if (b) {
      const a = abvCheck(b)
      const val = a.abv ?? a.target
      setAbv(val != null ? String(Math.round(val * 100) / 100) : '')
    } else setAbv('')
  }

  async function save() {
    setSaving(true); setError(null)
    const row = {
      batch_id: batch.id, kind, litres: Number(litres), change_date: date, stage: stageOf(batch), notes: notes.trim() || null,
      ...(kind === 'blend_in' ? {
        from_batch_id: src?.id ?? null,
        from_stage: src ? stageOf(src) : null,
        from_text: src ? null : fromText.trim() || null,
        abv_pct: abv === '' ? null : Number(abv),
      } : {}),
    }
    const { error } = await supabase.from('batch_volume_changes').insert(row)
    if (error) { setError(error.message); setSaving(false); return }
    onSaved(kind === 'dump'
      ? `Dumped ${fmtL(litres)} of #${batch.batch_number}.`
      : `Blended ${fmtL(litres)} ${src ? `of #${src.batch_number} ${src.beer_style}` : fromText.trim() ? `of ${fromText.trim()}` : ''} into #${batch.batch_number}.`)
    setKind(null); setLitres(''); setFrom(''); setFromText(''); setAbv(''); setNotes(''); setSaving(false)
  }

  const lbl = { display: 'flex', flexDirection: 'column', gap: 2 }
  if (!kind) return (
    <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
      <button className="secondary" onClick={() => setKind('dump')}>Dump beer…</button>
      <button className="secondary" onClick={() => setKind('blend_in')}>Blend in beer…</button>
    </div>
  )
  const ok = Number(litres) > 0 && date && (kind === 'dump' || (from && (from !== 'stock' || fromText.trim())))
  return (
    <div>
      {nowL ? <p style={{ color: 'var(--ink2)', margin: '0 0 0.4rem' }}>About {fmtL(nowL)} in the tank now.</p> : null}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>
        <label style={{ ...lbl, maxWidth: 160 }}>{kind === 'dump' ? 'Litres dumped' : 'Litres blended in'}<input type="number" inputMode="numeric" value={litres} onChange={(e) => setLitres(e.target.value)} /></label>
        <label style={{ ...lbl, maxWidth: 170 }}>Date<input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></label>
      </div>
      {kind === 'blend_in' && (
        <>
          <label style={{ ...lbl, marginTop: '0.5rem' }}>From
            <select value={from} onChange={(e) => pickFrom(e.target.value)}>
              <option value="">Choose…</option>
              {others.map((b) => <option key={b.id} value={b.id}>#{b.batch_number} {b.beer_style}{b.tanks?.name ? ` (${tankLabel(b.tanks.name)})` : ''}</option>)}
              <option value="stock">Packaged stock (kegs, cubes)</option>
            </select>
          </label>
          {from === 'stock' && <label style={{ ...lbl, marginTop: '0.5rem' }}>What went in<input value={fromText} onChange={(e) => setFromText(e.target.value)} placeholder="e.g. 9 x 50 L In The Pines kegs" /></label>}
          {from && <label style={{ ...lbl, maxWidth: 160, marginTop: '0.5rem' }}>Its ABV %<input type="number" inputMode="decimal" step="0.01" value={abv} onChange={(e) => setAbv(e.target.value)} /></label>}
        </>
      )}
      <label style={{ ...lbl, marginTop: '0.5rem' }}>Notes<input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder={kind === 'dump' ? 'e.g. gravity too low' : 'e.g. short on volume'} /></label>
      <p style={{ color: 'var(--ink2)', fontSize: '0.85rem', margin: '0.5rem 0 0' }}>
        {kind === 'dump'
          ? 'The tank volume goes down by this much.'
          : `The tank volume goes up by this much${src ? ` and #${src.batch_number}'s goes down` : ''}; the ABV is worked out by volume with what was blended in.`}
      </p>
      {error && <p style={{ color: 'crimson' }}>{error}</p>}
      <div style={{ display: 'flex', gap: '0.5rem', marginTop: '0.5rem' }}>
        <button onClick={save} disabled={saving || !ok}>{saving ? '…' : kind === 'dump' ? 'Save dump' : 'Save blend'}</button>
        <button className="secondary" onClick={() => setKind(null)} disabled={saving}>Cancel</button>
      </div>
    </div>
  )
}
