import { useEffect, useMemo, useState } from 'react'
import { tankLabel } from '../lib/tanks'
import { addDays, todayIso, stepsForTank, planSteps, suggestBrightTank, btFreeAfter, emptyingDays, listScheduleEntries, saveScheduleEntry, createBooking, packTexts, defaultTurnSlots, TURN_SLOTS, MAX_TURNS_PER_DAY, BREW_LANES, LANE_LABEL, isWeekend, nextWorkday, addWorkdays, saveBeerColour, freePackLane, freePackSlots, createMixBooking, daysBetween } from '../lib/schedule'
import { beerStyle, savedBeerStyle, looseKey } from '../lib/beerColours'
import TurnSize, { isHighGravity, DEFAULT_KETTLE_FILL_L } from './TurnSize.jsx'
import { LITRES_PER_PALLET, CANS_PER_PALLET, CUBES_PER_PALLET } from '../lib/packaging'
import { profileOf, YIELD } from '../lib/forecast'
import { loadPackDemand, suggestPack } from '../lib/packSuggest'

const TURN_SIZES = [500, 1000, 1500, 2500]
const fmt = (isoDate) => new Date(`${isoDate}T00:00:00`).toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short' })

export default function BookBrewDialog({ tanks, brightTanks = [], recipes, templates, initial, onClose, onBooked }) {
  const realRecipes = recipes.filter((r) => !r.name.startsWith('Historical import'))
  // Hidden recipes (Recipes page) aren't offered in the list, unless one is already picked.
  const [recipeId, setRecipeId] = useState('')
  const [templateId, setTemplateId] = useState('')
  const [beerName, setBeerName] = useState(initial?.mix && !initial?.beer ? 'Megsy' : '')
  const [brewDate, setBrewDate] = useState(initial?.date ?? todayIso())
  const [tankId, setTankId] = useState(initial?.tankId ?? '')
  const [turnVolume, setTurnVolume] = useState(2500)
  const [kettleFill, setKettleFill] = useState(null)
  const pickTurnVolume = (v) => { setTurnVolume(v); if (isHighGravity(v) && kettleFill == null) setKettleFill(DEFAULT_KETTLE_FILL_L) }
  const [turns, setTurns] = useState(4)
  // Brewed (brewhouse, then an FV) or mixed straight into a bright tank (Megsy).
  const [mode, setMode] = useState(initial?.mix || (initial?.beer && !profileOf(initial.beer).brewhouse) ? 'mix' : 'brew')
  const isMix = mode === 'mix'
  const [mixBtId, setMixBtId] = useState(initial?.btId ?? '')
  const [mixL, setMixL] = useState(String(initial?.litres ?? 5000))
  const [notes, setNotes] = useState('')
  const [pack, setPack] = useState({ pallets: '', kegs_50: '', kegs_30: '', kegs_20: '' })
  const [windowEntries, setWindowEntries] = useState([])
  const [packPick, setPackPick] = useState({}) // kind -> 'date|slot|lane' when both columns are taken
  const [colours, setColours] = useState(null) // { bg, fg } for a beer with no colours yet
  const [picked, setPicked] = useState(null) // brewhouse turn slots picked by hand; null = suggested
  const [btChoice, setBtChoice] = useState('auto')
  const [keepFilter, setKeepFilter] = useState(false) // true = keep the template's filter day even with no bright tank free // 'auto' = use the suggestion, '' = none, or a tank id
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(null)
  // Forecast and stock, for a suggested cubes / kegs split.
  const [demand, setDemand] = useState(null)
  useEffect(() => {
    loadPackDemand().then(setDemand).catch(() => setDemand(null))
  }, [])

  const template = templates.find((t) => t.id === templateId)
  const tank = tanks.find((t) => t.id === tankId)
  const steps = template && tank ? stepsForTank(template, tank) : []
  const lastDay = steps.reduce((m, s) => Math.max(m, s.day), 1)

  // Opened for a beer (the Forecast page's Book button): its template, recipe and batch size.
  useEffect(() => {
    if (!initial?.beer) return
    const key = looseKey(initial.beer)
    const t = templates.find((x) => looseKey(x.name) === key)
    const r = [...realRecipes].sort((a, b) => (a.is_active === false) - (b.is_active === false)).find((x) => (t && x.cellar_template_id === t.id) || looseKey(x.name) === key)
    if (r) pickRecipe(r.id)
    else if (t) { setTemplateId(t.id); setBeerName(t.name) }
    else setBeerName(initial.beer)
    if (initial.litres) {
      const size = [2500, 1500, 1000].find((v) => initial.litres % v === 0 && initial.litres / v <= 4) ?? 2500
      setTurnVolume(size)
      setTurns(Math.max(1, Math.min(4, Math.round(initial.litres / size))))
    }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // Picking a recipe fills in its linked template and name; picking a template fills the name.
  function pickRecipe(id) {
    setRecipeId(id)
    const r = realRecipes.find((x) => x.id === id)
    if (r?.cellar_template_id) setTemplateId(r.cellar_template_id)
    // The schedule uses the template's short name (e.g. In The Pines is "ITP").
    if (r) setBeerName(templates.find((t) => t.id === r.cellar_template_id)?.name ?? r.name)
  }
  function pickTemplate(id) {
    setTemplateId(id)
    const t = templates.find((x) => x.id === id)
    if (t && !beerName) setBeerName(t.name)
  }

  // The schedule around this brew: tank clashes, brewhouse slots already taken, and bright
  // tanks (a week either side, for emptying and weekend moves).
  useEffect(() => {
    if (!brewDate) return
    const until = addDays(brewDate, lastDay + 50) // room to hold the beer in the FV for a bright tank
    listScheduleEntries(addDays(brewDate, -7), until)
      .then(setWindowEntries)
      .catch(() => setWindowEntries([]))
  }, [brewDate, lastDay])
  const clashes = useMemo(() => {
    const until = addDays(brewDate, lastDay - 1)
    return windowEntries.filter((r) => r.tank_id === tankId && r.entry_date >= brewDate && r.entry_date <= until).sort((a, b) => a.entry_date.localeCompare(b.entry_date))
  }, [windowEntries, tankId, brewDate, lastDay])

  // Brewhouse turns: which slots each goes in. Suggested = the first free ones from the brew
  // day (or from the cell double-clicked); the brewer can pick others.
  // Turns already booked can be dragged to another slot to make room; those moves are saved
  // when this brew is booked.
  const [moves, setMoves] = useState({}) // entry id -> { date, slot, lane }
  const brewEntries = useMemo(() => windowEntries.filter((e) => BREW_LANES.includes(e.lane) && e.text?.trim()).map((e) => {
    const m = moves[e.id]
    return m ? { ...e, entry_date: m.date, slot: m.slot, lane: m.lane, moved: true } : e
  }), [windowEntries, moves])
  const takenTurns = useMemo(() => {
    const m = new Map()
    for (const e of brewEntries) m.set(`${e.entry_date}|${e.slot}|${e.lane}`, e.text)
    return m
  }, [brewEntries])
  const takenEntry = (k) => brewEntries.find((e) => `${e.entry_date}|${e.slot}|${e.lane}` === k)
  const suggestedTurns = useMemo(() => {
    const free = defaultTurnSlots(brewDate, 40, new Set(takenTurns.keys()))
    const first = initial?.firstTurn && initial.firstTurn.date === brewDate ? free.findIndex((t) => t.date === initial.firstTurn.date && t.slot === initial.firstTurn.slot && t.lane === initial.firstTurn.lane) : -1
    return free.slice(Math.max(0, first), Math.max(0, first) + turns)
  }, [brewDate, turns, takenTurns, initial])
  useEffect(() => setPicked(null), [brewDate, turns])
  const turnSlots = picked ?? suggestedTurns
  const turnKey = (t) => `${t.date}|${t.slot}|${t.lane}`
  const slotDays = useMemo(() => {
    const days = [brewDate]
    while (days.length < 3) days.push(nextWorkday(addDays(days[days.length - 1], 1)))
    for (const t of turnSlots) if (!days.includes(t.date)) days.push(t.date)
    for (const m of Object.values(moves)) if (!days.includes(m.date)) days.push(m.date)
    return days.sort()
  }, [brewDate, turnSlots, moves])
  // At most MAX_TURNS_PER_DAY turns a day, this brew's and ones already booked together.
  const dayFull = (date) => [...takenTurns.keys()].filter((k) => k.startsWith(`${date}|`)).length + turnSlots.filter((x) => x.date === date).length >= MAX_TURNS_PER_DAY
  // Move this brew's turn or a booked turn to a free slot (the day must have room once it's gone).
  function moveTo(item, t) {
    const k = turnKey(t)
    if (takenTurns.has(k) || turnSlots.some((x) => turnKey(x) === k)) return
    const leaving = item.own != null ? turnSlots[item.own] : (() => { const e = brewEntries.find((x) => x.id === item.entry); return e && { date: e.entry_date } })()
    if (!leaving) return
    if (leaving.date !== t.date && dayFull(t.date)) return
    if (item.own != null) setPicked(turnSlots.map((x, i) => (i === item.own ? t : x)).sort((a, b) => turnKey(a).localeCompare(turnKey(b))))
    else {
      setPicked(turnSlots) // keep this brew's turns where they are; don't re-suggest into the gap
      setMoves((m) => ({ ...m, [item.entry]: t }))
    }
  }
  const dragStart = (item) => (e) => { e.dataTransfer.setData('text/plain', JSON.stringify(item)); e.dataTransfer.effectAllowed = 'move' }
  const dropOn = (t) => (e) => { e.preventDefault(); try { moveTo(JSON.parse(e.dataTransfer.getData('text/plain')), t) } catch { /* not ours */ } }
  const moveList = brewEntries.filter((e) => e.moved).map((e) => {
    const from = windowEntries.find((x) => x.id === e.id)
    return { id: e.id, text: e.text, from: `${fmt(from.entry_date)} ${from.slot} ${LANE_LABEL[from.lane]}`, to: `${fmt(e.entry_date)} ${e.slot} ${LANE_LABEL[e.lane]}` }
  })

  function toggleTurn(t) {
    const cur = turnSlots
    const k = turnKey(t)
    if (cur.some((x) => turnKey(x) === k)) setPicked(cur.filter((x) => turnKey(x) !== k))
    else if (cur.length < turns && !dayFull(t.date)) setPicked([...cur, t].sort((a, b) => turnKey(a).localeCompare(turnKey(b))))
  }

  // Filter day (never a weekend) moves the beer to a bright tank; suggest one that's free
  // from then until it's packaged and the tank is emptied. When none is free on the template's
  // filter day, hold the beer in the FV until the first day one is (while the FV stays free).
  const basePlan = planSteps(brewDate, steps)
  const autoHold = useMemo(() => {
    if (isMix || !basePlan.filter || !tank) return { hold: 0 }
    const litres = turnVolume * turns
    if (suggestBrightTank(brightTanks, windowEntries, basePlan.filter.date, basePlan.pack?.date, litres)) return { hold: 0 }
    let last = basePlan.filter.date
    for (let h = 1; h <= 35; h++) {
      const p = planSteps(brewDate, steps, h)
      if (p.filter.date === last) continue
      // The FV has to stay free for the extra days.
      if (windowEntries.some((e) => e.tank_id === tank.id && (e.text ?? '').trim() && e.entry_date > last && e.entry_date <= p.filter.date)) return { hold: 0, fvBusy: true }
      last = p.filter.date
      const bt = suggestBrightTank(brightTanks, windowEntries, p.filter.date, p.pack?.date, litres)
      if (bt) return { hold: h, bt }
    }
    return { hold: 0 }
  }, [isMix, brewDate, steps, tank, brightTanks, windowEntries, turnVolume, turns]) // eslint-disable-line react-hooks/exhaustive-deps
  const hold = !keepFilter && btChoice === 'auto' ? autoHold.hold : 0
  const plan = hold ? planSteps(brewDate, steps, hold) : basePlan
  // A mix: in on the mix day, Can & Keg the next working day.
  const batchL = isMix ? Number(mixL) || 0 : turnVolume * turns
  const mixPack = { date: addWorkdays(brewDate, 1), slot: 'AM' }
  const mixSuggested = isMix ? suggestBrightTank(brightTanks, windowEntries, brewDate, mixPack.date, batchL) : null
  const mixTank = mixBtId ? brightTanks.find((t) => t.id === mixBtId) : mixSuggested
  const filterStep = plan.filter
  const filterDate = plan.filter?.date ?? null
  const rawFilterDate = plan.filter ? addDays(brewDate, plan.filter.day - 1) : null
  const packDate = plan.pack?.date ?? null
  const suggestedBt = filterStep ? suggestBrightTank(brightTanks, windowEntries, filterDate, packDate, turnVolume * turns) : null
  const brightTank = btChoice === 'auto' ? suggestedBt : brightTanks.find((t) => t.id === btChoice) ?? null

  // What goes where: FV jobs up to Filter, then (if a bright tank is set) the beer's arrival and BT jobs.
  const preview = useMemo(() => {
    const name = (s) => (s.task === template?.name ? beerName || s.task : s.task)
    const inFv = brightTank && plan.filter ? plan.fv : [...plan.fv, ...plan.afterFilter]
    const rows = inFv.map((s, i) => ({ key: 'f' + i, date: s.date, slot: s.slot, text: name(s), where: tank ? tankLabel(tank.name) : '' }))
    if (brightTank && plan.filter) {
      rows.push({ key: 'arr', date: plan.filter.date, slot: plan.filter.slot, text: `${beerName || 'beer'} in`, where: tankLabel(brightTank.name) })
      plan.bt.forEach((s, i) => rows.push({ key: 'b' + i, date: s.date, slot: s.slot, text: s.task, where: tankLabel(brightTank.name) }))
    }
    return rows
  }, [plan, beerName, template, brightTank, tank])

  // A specialty / new beer has no colours yet: pick them here, saved with the booking.
  const newBeer = beerName.trim() && !savedBeerStyle(beerName.trim())
  const shown = colours ?? beerStyle(beerName.trim()) ?? { bg: '#ffffff', fg: '#1d2421' }

  // Both Canning (or Kegging) columns taken on pack day: pick another slot.
  const packAt = isMix ? mixPack : plan.pack
  const packClash = packAt ? Object.entries(packTexts(pack)).filter(([kind, t]) => t && !freePackLane(kind, packAt.date, packAt.slot, windowEntries)).map(([kind]) => kind) : []
  const packSlots = Object.fromEntries(packClash.filter((k) => packPick[k]).map((k) => {
    const [date, slot, lane] = packPick[k].split('|')
    return [k, { date, slot, lane }]
  }))

  async function book() {
    setSaving(true)
    setError(null)
    try {
      if (newBeer) await saveBeerColour(beerName.trim(), shown.bg, shown.fg)
      for (const [id, t] of Object.entries(moves)) await saveScheduleEntry({ id, entry_date: t.date, slot: t.slot, lane: t.lane })
      const b = isMix
        ? await createMixBooking({ date: brewDate, beerName: beerName.trim(), brightTank: mixTank, litres: batchL, pack, packSlots, notes })
        : await createBooking({ brewDate, beerName: beerName.trim(), recipeId, template, tank, brightTank, turnVolumeL: turnVolume, kettleFillL: isHighGravity(turnVolume) ? kettleFill : null, turnQuantity: turns, turnSlots, packSlots, notes, pack, holdDays: hold })
      onBooked(b)
    } catch (e) {
      setError(e.message)
      setSaving(false)
    }
  }

  const tooBig = tank?.capacity_l != null && turnVolume * turns > Number(tank.capacity_l)
  const mixTooBig = isMix && mixTank?.capacity_l != null && batchL > Number(mixTank.capacity_l)
  const ready = isMix
    ? beerName.trim() && brewDate && mixTank && batchL > 0 && !mixTooBig && packClash.every((k) => packPick[k])
    : beerName.trim() && brewDate && tank && template && !tooBig && turnSlots.length === turns && packClash.every((k) => packPick[k])
  const packLitres = Math.round((Number(pack.pallets) || 0) * LITRES_PER_PALLET + [50, 30, 20].reduce((t, l) => t + (Number(pack[`kegs_${l}`]) || 0) * l, 0))
  const overPacked = packLitres > batchL
  const packWhen = packAt
  const recipeName = realRecipes.find((r) => r.id === recipeId)?.name
  const split = useMemo(
    () => suggestPack({ demand, beerName, recipeName, batchL, packDate: packWhen?.date ?? addDays(brewDate, 21) }),
    [demand, beerName, recipeName, brewDate, batchL, packWhen?.date])

  return (
    <div className="sc-overlay" onClick={onClose}>
      <div className="sc-dialog" style={{ maxWidth: 560 }} onClick={(e) => e.stopPropagation()}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <h3 style={{ margin: 0 }}>{isMix ? 'Book a mix' : 'Book a brew'}</h3>
          <button className="secondary" onClick={onClose} aria-label="Close">✕</button>
        </div>
        <div className="calc-tabs" style={{ margin: '0.5rem 0 0' }}>
          <button type="button" className={isMix ? 'secondary' : ''} onClick={() => setMode('brew')}>Brew (brewhouse, then an FV)</button>
          <button type="button" className={isMix ? '' : 'secondary'} onClick={() => { setMode('mix'); if (!beerName.trim()) setBeerName('Megsy') }}>Mix in a bright tank</button>
        </div>

        <div className="sc-form">
          {!isMix && (<>
          <label>Recipe (optional)
            <select value={recipeId} onChange={(e) => pickRecipe(e.target.value)}>
              <option value="">No recipe yet</option>
              {realRecipes.filter((r) => r.is_active !== false || r.id === recipeId).map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
            </select>
          </label>
          <label>Cellar template
            <select value={templateId} onChange={(e) => pickTemplate(e.target.value)}>
              <option value="">Pick a template…</option>
              {templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          </label>
          </>)}
          <label>Beer name on the schedule
            <input value={beerName} onChange={(e) => setBeerName(e.target.value)} placeholder="e.g. Drift XPA" />
          </label>
          {newBeer && (
            <div className="sc-newbeer">
              <div><strong>New beer: pick its colours</strong> <span style={{ color: 'var(--ink2)', fontSize: '0.85rem' }}>used for {beerName.trim()} everywhere in the app</span></div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.8rem', flexWrap: 'wrap', marginTop: 4 }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>Cell <input type="color" value={shown.bg} onChange={(e) => setColours({ ...shown, bg: e.target.value })} /></label>
                <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>Font <input type="color" value={shown.fg} onChange={(e) => setColours({ ...shown, fg: e.target.value })} /></label>
                <span className="sc-chip" style={{ background: shown.bg, color: shown.fg }}>{beerName.trim()}</span>
              </div>
            </div>
          )}
          <label>{isMix ? 'Mix day' : 'Brew day'}
            <input type="date" value={brewDate} onChange={(e) => setBrewDate(e.target.value)} />
          </label>
          {isMix && (<>
            <label>Bright tank
              <select value={mixBtId} onChange={(e) => setMixBtId(e.target.value)}>
                <option value="">{mixSuggested ? `${tankLabel(mixSuggested.name)} (suggested, free ${fmt(brewDate)} to ${fmt(mixPack.date)})` : 'No free bright tank found, pick one'}</option>
                {brightTanks.map((t) => <option key={t.id} value={t.id}>{tankLabel(t.name)}{t.capacity_l != null ? ` (${Number(t.capacity_l).toLocaleString()} L)` : ''}</option>)}
              </select>
            </label>
            <label>Litres
              <input type="number" inputMode="numeric" min="0" step="500" value={mixL} onChange={(e) => setMixL(e.target.value)} />
            </label>
            {mixTooBig && <p className="sc-warn" style={{ margin: 0 }}>{batchL.toLocaleString()} L is more than {tankLabel(mixTank.name)} holds.</p>}
            {isWeekend(brewDate) && <p className="sc-warn" style={{ margin: 0 }}>{fmt(brewDate)} is a weekend.</p>}
            <p className="stock-muted" style={{ margin: 0, fontSize: '0.85rem' }}>
              {beerName.trim() || 'The beer'} goes into {mixTank ? tankLabel(mixTank.name) : 'the bright tank'} on {fmt(brewDate)}, Can &amp; Keg {fmt(mixPack.date)}. No brewhouse or FV.
            </p>
          </>)}
          {!isMix && (<>
          <label>Tank
            <select value={tankId} onChange={(e) => setTankId(e.target.value)}>
              <option value="">Pick a tank…</option>
              {tanks.map((t) => (
                <option key={t.id} value={t.id}>
                  {tankLabel(t.name)}{t.capacity_l != null ? ` (${Number(t.capacity_l).toLocaleString()} L)` : ''}
                </option>
              ))}
            </select>
          </label>
          <div>
            <div>Turns</div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem', marginTop: 2 }}>
              {[1, 2, 3, 4].map((n) => (
                <button key={n} className={turns === n ? '' : 'secondary'} onClick={() => setTurns(n)}>{n}</button>
              ))}
            </div>
            <div style={{ marginTop: 6 }}>
              <TurnSize sizes={TURN_SIZES} value={turnVolume} onChange={pickTurnVolume} kettleFill={kettleFill} onKettleFill={setKettleFill} />
            </div>
            <div style={{ color: tooBig ? 'crimson' : 'var(--ink2)', fontSize: '0.85rem', marginTop: 4 }}>
              {((turnVolume || 0) * turns).toLocaleString()} L{tooBig ? ` is more than ${tankLabel(tank.name)} holds` : ''}
            </div>
          </div>
          <div>
            <div>Brewhouse slots <span style={{ color: 'var(--ink2)', fontSize: '0.85rem' }}>· {turnSlots.length} of {turns} picked{picked ? '' : ' (suggested: the first free ones)'}</span></div>
            <table className="turn-picker">
              <thead>
                <tr><th></th>{TURN_SLOTS.map(([slot, lane]) => <th key={slot + lane}>{slot} {LANE_LABEL[lane]}</th>)}</tr>
              </thead>
              <tbody>
                {slotDays.map((d) => (
                  <tr key={d} className={isWeekend(d) ? 'turn-wkend' : ''}>
                    <th>{fmt(d)}</th>
                    {TURN_SLOTS.map(([slot, lane]) => {
                      const t = { date: d, slot, lane }
                      const k = turnKey(t)
                      const taken = takenTurns.get(k)
                      const n = turnSlots.findIndex((x) => turnKey(x) === k)
                      return (
                        <td key={k} onDragOver={(e) => !taken && n < 0 && e.preventDefault()} onDrop={dropOn(t)}>
                          {taken ? (() => {
                            const e = takenEntry(k)
                            return (
                              <span className={'turn-taken' + (e.moved ? ' turn-moved' : '')} title="Booked: drag it to a free slot to move it"
                                draggable onDragStart={dragStart({ entry: e.id })}>{taken}</span>
                            )
                          })() : (
                            <button type="button" className={n >= 0 ? 'turn-on' : 'secondary' + (turnSlots.length >= turns || dayFull(d) ? ' turn-off' : '')} onClick={() => toggleTurn(t)}
                              draggable={n >= 0} onDragStart={n >= 0 ? dragStart({ own: n }) : undefined} title={n >= 0 ? 'Drag to move, click to remove' : undefined}>
                              {n >= 0 ? `Turn ${n + 1}` : '+'}
                            </button>
                          )}
                        </td>
                      )
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="stock-muted" style={{ fontSize: '0.8rem', marginTop: 4 }}>Clash? Drag a turn onto a free slot to move it, booked ones too.</div>
            {moveList.length > 0 && (
              <div className="turn-moves">
                Will also move: {moveList.map((m) => `${m.text} ${m.from} → ${m.to}`).join('; ')}{' '}
                <button type="button" className="secondary" style={{ padding: '1px 8px', fontSize: '0.75rem' }} onClick={() => setMoves({})}>Undo moves</button>
              </div>
            )}
            {turnSlots.length < turns && <div className="sc-warn" style={{ margin: '4px 0 0' }}>Pick {turns - turnSlots.length} more slot{turns - turnSlots.length === 1 ? '' : 's'}.</div>}
            {isWeekend(brewDate) && <div className="sc-warn" style={{ margin: '4px 0 0' }}>{fmt(brewDate)} is a weekend.</div>}
          </div>
          {filterStep && (
            <label>Bright tank on filter day ({fmt(filterDate)}{rawFilterDate !== filterDate ? `, moved from ${fmt(rawFilterDate)} as we don't work weekends` : ''})
              <select value={btChoice} onChange={(e) => setBtChoice(e.target.value)}>
                <option value="auto">{suggestedBt ? `${tankLabel(suggestedBt.name)} (suggested, free ${fmt(filterDate)} to ${fmt(btFreeAfter(suggestedBt, packDate))}, ${emptyingDays(suggestedBt)} day${emptyingDays(suggestedBt) > 1 ? 's' : ''} to empty)` : 'No free bright tank found'}</option>
                {brightTanks.map((t) => (
                  <option key={t.id} value={t.id}>
                    {tankLabel(t.name)}{t.capacity_l != null ? ` (${Number(t.capacity_l).toLocaleString()} L)` : ''}
                  </option>
                ))}
                <option value="">Leave in the FV for now</option>
              </select>
            </label>
          )}
          {filterStep && hold > 0 && (
            <p className="sc-warn" style={{ margin: 0 }}>
              No bright tank is free from {fmt(basePlan.filter.date)}, so Filter is moved to {fmt(filterDate)} ({daysBetween(basePlan.filter.date, filterDate)} day{daysBetween(basePlan.filter.date, filterDate) === 1 ? '' : 's'} longer in the FV), when {tankLabel(suggestedBt?.name ?? '')} is free. Packaging moves with it.{' '}
              <button type="button" className="secondary" style={{ padding: '1px 8px', fontSize: '0.75rem' }} onClick={() => setKeepFilter(true)}>Keep {fmt(basePlan.filter.date)}</button>
            </p>
          )}
          {filterStep && keepFilter && autoHold.hold > 0 && (
            <p className="stock-muted" style={{ margin: 0, fontSize: '0.8rem' }}>
              Keeping the template's filter day. <button type="button" className="secondary" style={{ padding: '1px 8px', fontSize: '0.75rem' }} onClick={() => setKeepFilter(false)}>Move Filter to when a bright tank is free</button>
            </p>
          )}
          {filterStep && btChoice === 'auto' && !suggestedBt && autoHold.fvBusy && (
            <p className="sc-warn" style={{ margin: 0 }}>The FV is booked again before a bright tank frees up, so Filter can't be held back.</p>
          )}
          {filterStep && btChoice === 'auto' && !suggestedBt && (
            <p className="sc-warn" style={{ margin: 0 }}>No bright tank is empty and big enough from {fmt(filterDate)} until it's packaged ({fmt(packDate)}) and emptied. Pick one anyway, or leave it in the FV and move it later.</p>
          )}
          </>)}
          <div>
            <div>Packaging plan</div>
            <div className="sc-pack-grid">
              <label>Can pallets<input type="number" inputMode="numeric" min="0" step="1" value={pack.pallets} onChange={(e) => setPack({ ...pack, pallets: e.target.value.replace(/\D/g, '') })} /></label>
              {[50, 30, 20].map((l) => (
                <label key={l}>{l} L kegs<input type="number" inputMode="numeric" min="0" value={pack[`kegs_${l}`]} onChange={(e) => setPack({ ...pack, [`kegs_${l}`]: e.target.value })} /></label>
              ))}
            </div>
            <div style={{ color: overPacked ? 'crimson' : 'var(--ink2)', fontSize: '0.85rem', marginTop: 4 }}>
              {packLitres.toLocaleString()} L packaged of {batchL.toLocaleString()} L {isMix ? 'mixed' : 'brewed'}
              {overPacked ? ' (more than the batch)' : ''}
              {packWhen ? ` · ${fmt(packWhen.date)} ${packWhen.slot}` : ''}
            </div>
            {packClash.map((kind) => {
              const opts = freePackSlots(kind, packWhen.date, packWhen.slot, windowEntries)
              return (
                <label key={kind} className="sc-warn" style={{ margin: '4px 0 0', display: 'block' }}>
                  Both {kind} columns are already booked {fmt(packWhen.date)} {packWhen.slot}. Pick when to {kind === 'canning' ? 'can' : 'keg'}:
                  <select value={packPick[kind] ?? ''} onChange={(e) => setPackPick({ ...packPick, [kind]: e.target.value })} style={{ display: 'block', marginTop: 4 }}>
                    <option value="">Pick a slot…</option>
                    {opts.map((o) => <option key={o.date + o.slot + o.lane} value={`${o.date}|${o.slot}|${o.lane}`}>{fmt(o.date)} {o.slot} · {LANE_LABEL[o.lane]} column {o.lane.slice(-1)}</option>)}
                  </select>
                </label>
              )
            })}
            {Number(pack.pallets) > 0 && (
              <div style={{ color: 'var(--ink2)', fontSize: '0.8rem' }}>
                {pack.pallets} pallet{Number(pack.pallets) === 1 ? '' : 's'} = {(Number(pack.pallets) * CANS_PER_PALLET).toLocaleString()} cans = {Number(pack.pallets) * CUBES_PER_PALLET} cubes
              </div>
            )}
            {split ? (
              <div className="sc-split">
                <div>
                  <strong>Suggested from the forecast:</strong> {split.pallets} pallet{split.pallets === 1 ? '' : 's'} ({split.pallets * CUBES_PER_PALLET} cubes) and {split.kegs} × 50 L kegs
                  <span className="sc-split-why">
                    {' '}· {Math.round(split.cubeShare * 100)}% cubes / {100 - Math.round(split.cubeShare * 100)}% kegs of about {Math.round(split.packagedL).toLocaleString()} L packaged
                    {split.eff
                      ? ` (${Math.round(split.eff.overall * 100)}% overall efficiency, the average of ${split.eff.n} ${beerName.trim() || 'batches'} batches in the last 12 months)`
                      : ` (${Math.round(YIELD * 100)}% yield: not enough finished batches of this beer to use its own efficiency)`}
                    {split.byNeed
                      ? `. On ${fmt(split.packDate)} you'd be short ${Math.round(Math.max(0, split.cube.goal - split.cube.atPack))} cubes and ${Math.round(Math.max(0, split.keg.goal - split.keg.atPack))} kegs of ${demand.weeks} weeks' stock.`
                      : `. Stock covers ${demand.weeks} weeks either way, so this follows the forecast mix.`}
                  </span>
                </div>
                <button type="button" className="secondary" onClick={() => setPack({ ...pack, pallets: String(split.pallets), kegs_50: String(split.kegs) })}>Use suggestion</button>
              </div>
            ) : (
              <div style={{ color: 'var(--ink2)', fontSize: '0.8rem' }}>Split depends on SKU and demand; enter what this batch needs.{beerName && demand ? ' (No forecast for this beer yet.)' : ''}</div>
            )}
          </div>
          <label>Notes
            <input value={notes} onChange={(e) => setNotes(e.target.value)} />
          </label>
        </div>

        {!isMix && clashes.length > 0 && (
          <p className="sc-warn">
            ⚠ {tankLabel(tank?.name)} already has {clashes.length} job{clashes.length === 1 ? '' : 's'} on the schedule between {fmt(brewDate)} and {fmt(addDays(brewDate, lastDay - 1))}
            {' '}(first: {fmt(clashes[0].entry_date)} “{clashes[0].text}”). You can still book it.
          </p>
        )}

        {!isMix && preview.length > 0 && (
          <details style={{ marginTop: '0.5rem' }}>
            <summary style={{ cursor: 'pointer' }}>Cellar plan ({preview.length} jobs, to {fmt(preview[preview.length - 1].date)})</summary>
            <ul style={{ margin: '0.4rem 0 0', paddingLeft: '1.2rem', fontSize: '0.85rem' }}>
              {preview.map((p) => <li key={p.key}>{fmt(p.date)} {p.slot} · {p.where} · {p.text}</li>)}
              {packWhen && Object.entries(packTexts(pack)).filter(([, t]) => t).map(([kind, t]) => {
                const at = packSlots[kind] ?? { ...packWhen, lane: freePackLane(kind, packWhen.date, packWhen.slot, windowEntries) }
                return <li key={kind}>{fmt(at.date)} {at.slot} · {at.lane ? `${LANE_LABEL[at.lane]} column ${at.lane.slice(-1)}` : `${kind === 'canning' ? 'Canning' : 'Kegging'} (pick a slot)`} · {t}</li>
              })}
            </ul>
          </details>
        )}

        {error && <p style={{ color: 'crimson' }}>{error}</p>}
        <button onClick={book} disabled={!ready || saving} style={{ marginTop: '0.75rem' }}>{saving ? 'Booking…' : 'Book it'}</button>
      </div>
    </div>
  )
}
