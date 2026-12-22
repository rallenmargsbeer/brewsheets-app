import { supabase } from '../supabaseClient'

// ---- Recipes ----

export async function listRecipes() {
  const { data, error } = await supabase
    .from('recipes')
    .select('*')
    .order('name')
  if (error) throw error
  return data
}

// Hidden recipes stay in the Recipes list (under Hidden) but not in the brew-day picker.
export async function setRecipeHidden(id, hidden) {
  const { error } = await supabase.from('recipes').update({ is_active: !hidden }).eq('id', id)
  if (error) throw error
}

export async function getRecipe(id) {
  const { data, error } = await supabase
    .from('recipes')
    .select(
      '*, recipe_grist_items(*), recipe_water_additions(*), recipe_kettle_additions(*), recipe_whirlpool_additions(*), recipe_fermenter_additions(*), recipe_blend_items(*)'
    )
    .eq('id', id)
    .single()
  if (error) throw error
  return data
}

export async function upsertRecipe(recipe) {
  const { data, error } = await supabase
    .from('recipes')
    .upsert(recipe)
    .select()
    .single()
  if (error) throw error
  return data
}

export async function deleteRecipe(id) {
  const { error } = await supabase.from('recipes').delete().eq('id', id)
  if (error) throw error
}

export async function replaceGristItems(recipeId, items) {
  await supabase.from('recipe_grist_items').delete().eq('recipe_id', recipeId)
  if (items.length === 0) return
  const { error } = await supabase.from('recipe_grist_items').insert(
    items.map((it, i) => ({ ...it, recipe_id: recipeId, sort_order: i }))
  )
  if (error) throw error
}

export async function replaceWaterAdditions(recipeId, items) {
  await supabase
    .from('recipe_water_additions')
    .delete()
    .eq('recipe_id', recipeId)
  if (items.length === 0) return
  const { error } = await supabase.from('recipe_water_additions').insert(
    items.map((it, i) => ({ ...it, recipe_id: recipeId, sort_order: i }))
  )
  if (error) throw error
}

export async function replaceKettleAdditions(recipeId, items) {
  await supabase
    .from('recipe_kettle_additions')
    .delete()
    .eq('recipe_id', recipeId)
  if (items.length === 0) return
  const { error } = await supabase.from('recipe_kettle_additions').insert(
    items.map((it, i) => ({ ...it, recipe_id: recipeId, sort_order: i }))
  )
  if (error) throw error
}

export async function replaceWhirlpoolAdditions(recipeId, items) {
  await supabase
    .from('recipe_whirlpool_additions')
    .delete()
    .eq('recipe_id', recipeId)
  if (items.length === 0) return
  const { error } = await supabase.from('recipe_whirlpool_additions').insert(
    items.map((it, i) => ({ ...it, recipe_id: recipeId, sort_order: i }))
  )
  if (error) throw error
}

// RTD blend ingredients, per litre of finished blend.
export async function replaceBlendItems(recipeId, items) {
  await supabase.from('recipe_blend_items').delete().eq('recipe_id', recipeId)
  if (items.length === 0) return
  const { error } = await supabase.from('recipe_blend_items').insert(items.map((it, i) => ({ ...it, recipe_id: recipeId, sort_order: i })))
  if (error) throw error
}

export async function upsertBlendItems(rows) {
  if (!rows.length) return
  const { error } = await supabase.from('batch_blend_items').upsert(rows)
  if (error) throw error
}

export async function replaceFermenterAdditions(recipeId, items) {
  await supabase
    .from('recipe_fermenter_additions')
    .delete()
    .eq('recipe_id', recipeId)
  if (items.length === 0) return
  const { error } = await supabase.from('recipe_fermenter_additions').insert(
    items.map((it, i) => ({ ...it, recipe_id: recipeId, sort_order: i }))
  )
  if (error) throw error
}

// ---- Ingredients (imported from Unleashed) ----

export async function listIngredients() {
  const { data, error } = await supabase
    .from('ingredients')
    .select('*')
    .order('name')
  if (error) throw error
  return data
}

// Ingredients sync from Unleashed daily (ingredient-sync function, read-only toward
// Unleashed). New ones come in flagged needs_review for an editor to check.
export async function syncIngredients() {
  const { data, error } = await supabase.functions.invoke('ingredient-sync', { body: { trigger: 'manual' } })
  if (error) {
    let text = error.message
    try { text = (await error.context.json()).error || text } catch { /* keep generic message */ }
    throw new Error(text)
  }
  return data
}

export async function ingredientSyncInfo() {
  const { data } = await supabase.from('unl_dataset').select('data').eq('key', 'ingredientSync').maybeSingle()
  return data?.data ?? null
}

export async function listIngredientsToReview() {
  const { data, error } = await supabase.from('ingredients').select('id, name').eq('needs_review', true).order('name')
  if (error) throw error
  return data
}

export async function markIngredientChecked(id) {
  const { data, error } = await supabase.from('ingredients').update({ needs_review: false }).eq('id', id).select().single()
  if (error) throw error
  return data
}

export async function updateIngredientPotentialPpg(id, potentialPpg) {
  const { data, error } = await supabase
    .from('ingredients')
    .update({ potential_ppg: potentialPpg })
    .eq('id', id)
    .select()
    .single()
  if (error) throw error
  return data
}

export async function updateIngredientLovibond(id, lovibond) {
  const { data, error } = await supabase
    .from('ingredients')
    .update({ color_lovibond: lovibond })
    .eq('id', id)
    .select()
    .single()
  if (error) throw error
  return data
}

export async function updateIngredientAlphaAcid(id, alphaAcidPct) {
  const { data, error } = await supabase
    .from('ingredients')
    .update({ alpha_acid_pct: alphaAcidPct })
    .eq('id', id)
    .select()
    .single()
  if (error) throw error
  return data
}

export async function updateIngredientSections(id, sections) {
  const { data, error } = await supabase
    .from('ingredients')
    .update({ sections })
    .eq('id', id)
    .select()
    .single()
  if (error) throw error
  return data
}

// ---- Tanks ----

export async function listTanks() {
  const { data, error } = await supabase.from('tanks').select('*').order('name')
  if (error) throw error
  return data
}

export async function upsertTank(tank) {
  const { data, error } = await supabase
    .from('tanks')
    .upsert(tank)
    .select()
    .single()
  if (error) throw error
  return data
}

// ---- Batches ----

export async function listBatches() {
  const { data, error } = await supabase
    .from('batches')
    .select('*, recipes(name, style), tanks(name)')
    .order('date_brewed', { ascending: false, nullsFirst: true })
  if (error) throw error
  return data
}

// Batches currently sitting in a tank, for the Tanks board.
export async function listBatchesInTanks(statuses) {
  const { data, error } = await supabase
    .from('batches')
    .select('id, batch_number, beer_style, status, date_brewed, bbt_transfer_date, tank_id, recipe_id, target_volume_l, brewhouse_yield_l, fv_to_bbt_l, daw_added_l, og_override, target_abv, tanks(name, tank_type), recipes(target_abv, target_fg, is_rtd), tank_additions(item_name, added_on, actual_qty), batch_blend_items(planned_qty, actual_qty, abv_pct), brew_runs(whirlpool_gravity, ko_flowmeter_l, correction_l, brew_run_ingredients(section, item_name)), fermentation_readings(id, gravity_plato, temp_panel, ph, notes, initials, reading_date, created_at), yeast_generation, yeast_name, vol_in:batch_volume_changes!batch_volume_changes_batch_id_fkey(*), vol_out:batch_volume_changes!batch_volume_changes_from_batch_id_fkey(*)')
    .not('tank_id', 'is', null)
    .in('status', statuses)
    .order('date_brewed', { ascending: false })
  if (error) throw error
  return data
}

// Batches out of the fermenter and ageing in barrels (no tank), oldest first.
export async function listBarrelled() {
  const { data, error } = await supabase
    .from('batches')
    .select('id, batch_number, beer_style, status, date_brewed, barrel_date, barrel_l, barrel_count, fv_to_bbt_l, daw_added_l, og_override, target_abv, recipes(target_abv, target_fg, is_rtd), batch_blend_items(planned_qty, actual_qty, abv_pct), brew_runs(whirlpool_gravity, ko_flowmeter_l, correction_l), fermentation_readings(gravity_plato, reading_date, created_at), vol_in:batch_volume_changes!batch_volume_changes_batch_id_fkey(*), vol_out:batch_volume_changes!batch_volume_changes_from_batch_id_fkey(*)')
    .eq('status', 'barrelled')
    .order('barrel_date')
  if (error) throw error
  return data
}

export async function getBatch(id) {
  const { data, error } = await supabase
    .from('batches')
    .select(
      '*, recipes(*, recipe_grist_items(*), recipe_water_additions(*), recipe_kettle_additions(*), recipe_whirlpool_additions(*), recipe_fermenter_additions(*), recipe_blend_items(*)), tanks(*), brew_runs(*, brew_run_ingredients(*)), fermentation_readings(*), cellar_tasks(*), tank_additions(*), batch_blend_items(*), vol_in:batch_volume_changes!batch_volume_changes_batch_id_fkey(*), vol_out:batch_volume_changes!batch_volume_changes_from_batch_id_fkey(*)'
    )
    .eq('id', id)
    .single()
  if (error) throw error
  return data
}

// Not a plain .upsert() on purpose: Postgres validates NOT NULL constraints
// against the *proposed insert row* of an upsert before it ever gets to the
// ON CONFLICT DO UPDATE path — so a partial payload like { id, turn_quantity }
// (e.g. bumping just one field on an existing batch) fails with "null value in
// column ... violates not-null constraint" even though it's really just an
// update. Routing to a real .update() when `id` is present avoids that
// entirely, while still supporting a plain .insert() for brand-new rows.
export async function upsertBatch(batch) {
  if (batch.id) {
    const { id, ...fields } = batch
    const { data, error } = await supabase
      .from('batches')
      .update(fields)
      .eq('id', id)
      .select()
      .single()
    if (error) throw error
    return data
  }
  const { data, error } = await supabase.from('batches').insert(batch).select().single()
  if (error) throw error
  return data
}

export async function deleteBatch(id) {
  const { error } = await supabase.from('batches').delete().eq('id', id)
  if (error) throw error
}

// ---- Brew runs ----

// Builds this turn's planned/actual ingredient list from the recipe, scaled to this
// turn's own volume (not the whole batch) — one row per grist/water/kettle/whirlpool/
// fermenter line. Snapshotted at turn-creation time so a later recipe edit never
// silently rewrites what a past brew day says it used; actual_qty starts equal to
// planned_qty and is what the brewer edits for a shortage or substitution.
function ingredientTimingNote(section, item) {
  if (section === 'kettle' && item.boil_time_min != null) return `${item.boil_time_min} min`
  if (section === 'whirlpool' && item.stand_time_min != null) return `${item.stand_time_min} min stand`
  if (section === 'fermenter' && item.timing_notes) return item.timing_notes
  return null
}

// bagCounts (grist only): { [recipe_grist_items.id]: bagsForThisTurn }. When a grist item has
// a pack_size_kg set AND this turn has a bag count for it, planned/actual is bag_count ×
// pack_size_kg instead of the usual qty_g_per_l × turnVolumeL — this is what lets a turn's
// sheet say "1 bag (25.00 kg)" instead of a computed-to-the-gram figure for something that's
// actually grabbed off the shelf by the whole bag. Everything else (no pack size, or no bag
// count supplied for this turn/item) keeps the original per-litre calc, bag_count stays null.
// Names of ingredients in Unleashed's "Yeast" group. Yeast is pitched on brew day so it
// stays on the brew sheet; every other fermenter addition (dry hops etc.) goes to the
// tank's checklist on the Cellar tab instead.
async function yeastNames() {
  const { data, error } = await supabase.from('ingredients').select('name').eq('unleashed_group', 'Yeast')
  if (error) throw error
  return new Set(data.map((d) => d.name))
}

// Fermenter additions (yeast) are for the whole batch, so they go on one turn only:
// `fermenterVolumeL` is the batch volume for that turn and 0 for the others.
export async function snapshotBrewRunIngredients(brewRunId, recipe, turnVolumeL, bagCounts = {}, fermenterVolumeL = turnVolumeL) {
  const yeast = (recipe.recipe_fermenter_additions ?? []).length ? await yeastNames() : new Set()
  const sections = [
    ['grist', recipe.recipe_grist_items ?? [], 'ingredient_name'],
    ['water', recipe.recipe_water_additions ?? [], 'additive_name'],
    ['kettle', recipe.recipe_kettle_additions ?? [], 'item_name'],
    ['whirlpool', recipe.recipe_whirlpool_additions ?? [], 'item_name'],
    ['fermenter', (recipe.recipe_fermenter_additions ?? []).filter((f) => yeast.has(f.item_name)), 'item_name'],
  ]
  const rows = []
  let sortOrder = 0
  for (const [section, items, nameKey] of sections) {
    if (section === 'fermenter' && !(fermenterVolumeL > 0)) continue
    for (const item of items) {
      const volumeL = section === 'fermenter' ? fermenterVolumeL : turnVolumeL
      let qty = item.qty_g_per_l != null ? item.qty_g_per_l * volumeL : null
      let bagCount = null
      if (section === 'grist' && item.pack_size_kg > 0 && bagCounts[item.id] != null) {
        bagCount = bagCounts[item.id]
        qty = bagCount * item.pack_size_kg * 1000
      }
      const timeMin =
        section === 'kettle' ? item.boil_time_min ?? null : section === 'whirlpool' ? item.stand_time_min ?? null : null
      rows.push({
        brew_run_id: brewRunId,
        section,
        addition_stage: section === 'water' ? item.addition_stage ?? null : null,
        timing_note: ingredientTimingNote(section, item),
        item_name: item[nameKey],
        planned_qty: qty,
        actual_qty: qty,
        bag_count: bagCount,
        time_min: timeMin,
        sort_order: sortOrder++,
      })
    }
  }
  if (rows.length === 0) return
  const { error } = await supabase.from('brew_run_ingredients').insert(rows)
  if (error) throw error
}

// Edits a single planned/actual ingredient row — item_name (substitution), actual_qty
// (shortage/overage), or extra_notes. Plain .update(), never touches planned_qty.
// Fermenter additions belong to the whole batch, on its first turn. A batch made the old
// way (or by an out-of-date page) has a share on every turn: fold the shares not yet added
// onto the first turn. Returns true if anything changed.
export async function consolidateFermenterLines(batch) {
  if (!['planned', 'brewing'].includes(batch.status)) return false
  const runs = [...(batch.brew_runs ?? [])].sort((a, b) => a.run_number - b.run_number)
  if (runs.length < 2) return false
  const first = runs[0]
  const strays = runs.slice(1).flatMap((r) => (r.brew_run_ingredients ?? []).filter((l) => l.section === 'fermenter' && !l.added_at))
  if (!strays.length) return false
  const qty = (v) => (v == null ? 0 : Number(v))
  const byName = new Map()
  for (const l of strays) byName.set(l.item_name, [...(byName.get(l.item_name) ?? []), l])
  for (const [name, lines] of byName) {
    const planned = lines.reduce((a, l) => a + qty(l.planned_qty), 0)
    const actual = lines.reduce((a, l) => a + qty(l.actual_qty ?? l.planned_qty), 0)
    const keep = (first.brew_run_ingredients ?? []).find((l) => l.section === 'fermenter' && l.item_name === name)
    if (keep) {
      const { error } = await supabase.from('brew_run_ingredients').update({ planned_qty: qty(keep.planned_qty) + planned, actual_qty: qty(keep.actual_qty ?? keep.planned_qty) + actual }).eq('id', keep.id)
      if (error) throw error
      const { error: e2 } = await supabase.from('brew_run_ingredients').delete().in('id', lines.map((l) => l.id))
      if (e2) throw e2
    } else {
      // Move the first stray line to turn 1 with the total; drop the rest.
      const [move, ...rest] = lines
      const { error } = await supabase.from('brew_run_ingredients').update({ brew_run_id: first.id, planned_qty: planned, actual_qty: actual }).eq('id', move.id)
      if (error) throw error
      if (rest.length) {
        const { error: e2 } = await supabase.from('brew_run_ingredients').delete().in('id', rest.map((l) => l.id))
        if (e2) throw e2
      }
    }
  }
  return true
}

// After the batch grows by a turn, the whole-batch fermenter lines (on its first turn)
// scale up to the new total. Lines the brewer has already changed keep their actual.
// When the target volume changes (a turn added), fermenter lines and the tank's planned
// additions not yet added follow the new target.
export async function rescaleFermenterLines(runs, oldTotalL, newTotalL, batchId = null) {
  if (!(oldTotalL > 0) || !(newTotalL > 0)) return
  const f = newTotalL / oldTotalL
  if (batchId) {
    const { data: adds, error: e1 } = await supabase.from('tank_additions').select('id, planned_qty').eq('batch_id', batchId).is('added_on', null).not('planned_qty', 'is', null)
    if (e1) throw e1
    for (const a of adds ?? []) {
      const { error } = await supabase.from('tank_additions').update({ planned_qty: Number(a.planned_qty) * f }).eq('id', a.id)
      if (error) throw error
    }
  }
  for (const run of runs) {
    for (const l of (run.brew_run_ingredients ?? []).filter((x) => x.section === 'fermenter')) {
      const planned = l.planned_qty == null ? null : Number(l.planned_qty) * f
      const untouched = l.actual_qty == null || Number(l.actual_qty) === Number(l.planned_qty)
      const { error } = await supabase.from('brew_run_ingredients').update({ planned_qty: planned, ...(untouched ? { actual_qty: planned } : {}) }).eq('id', l.id)
      if (error) throw error
    }
  }
}

export async function addBrewRunIngredient(row) {
  const { error } = await supabase.from('brew_run_ingredients').insert(row)
  if (error) throw error
}

export async function deleteBrewRunIngredient(id) {
  const { error } = await supabase.from('brew_run_ingredients').delete().eq('id', id)
  if (error) throw error
}

export async function updateBrewRunIngredient(id, fields) {
  const { data, error } = await supabase
    .from('brew_run_ingredients')
    .update(fields)
    .eq('id', id)
    .select()
    .single()
  if (error) throw error
  return data
}

// Creates `turnQuantity` blank brew_runs rows (run_number 1..N) in one go, right
// after a batch is created by the Add Brew wizard — one row per brewhouse turn — then
// snapshots each turn's ingredient list from the recipe. `recipe` must be the FULL
// recipe (from getRecipe, with its nested ingredient arrays), not the bare listRecipes()
// shape. `bagAllocations` (optional, grist only): { [gristItemId]: [countForTurn1,
// countForTurn2, ...] } — the Allocate Grist Bags wizard step's output.
export async function initializeBrewRuns(batchId, turnQuantity, recipe, turnVolumeL, bagAllocations = {}) {
  const rows = Array.from({ length: turnQuantity }, (_, i) => ({
    batch_id: batchId,
    run_number: i + 1,
  }))
  const { data: runs, error } = await supabase.from('brew_runs').insert(rows).select()
  if (error) throw error
  for (const [i, run] of runs.entries()) {
    const bagCounts = Object.fromEntries(
      Object.entries(bagAllocations).map(([itemId, counts]) => [itemId, counts[i] ?? 0])
    )
    // Yeast for the whole batch goes on turn 1.
    await snapshotBrewRunIngredients(run.id, recipe, turnVolumeL, bagCounts, i === 0 ? turnVolumeL * turnQuantity : 0)
  }
  await createTankAdditions(batchId, recipe, turnVolumeL * turnQuantity)
  return runs
}

// Same reasoning as upsertBatch above — routes to a real .update() when `id`
// is present so a partial payload (e.g. reopenStage's { id, mash_confirmed_at:
// null }) doesn't trip brew_runs' batch_id/run_number NOT NULL constraints.
export async function upsertBrewRun(run) {
  if (run.id) {
    const { id, ...fields } = run
    const { data, error } = await supabase
      .from('brew_runs')
      .update(fields)
      .eq('id', id)
      .select()
      .single()
    if (error) throw error
    return data
  }
  const { data, error } = await supabase.from('brew_runs').insert(run).select().single()
  if (error) throw error
  return data
}

export async function deleteBrewRun(id) {
  const { error } = await supabase.from('brew_runs').delete().eq('id', id)
  if (error) throw error
}

// ---- Fermentation readings ----

export async function upsertFermentationReading(reading) {
  const { data, error } = await supabase
    .from('fermentation_readings')
    .upsert(reading)
    .select()
    .single()
  if (error) throw error
  return data
}

// Change some fields of an existing reading.
export async function updateFermentationReading(id, fields) {
  const { error } = await supabase.from('fermentation_readings').update(fields).eq('id', id)
  if (error) throw error
}

export async function deleteFermentationReading(id) {
  const { error } = await supabase
    .from('fermentation_readings')
    .delete()
    .eq('id', id)
  if (error) throw error
}

// ---- Cellar tasks ----

export async function upsertCellarTask(task) {
  const { data, error } = await supabase
    .from('cellar_tasks')
    .upsert(task)
    .select()
    .single()
  if (error) throw error
  return data
}

export async function deleteCellarTask(id) {
  const { error } = await supabase.from('cellar_tasks').delete().eq('id', id)
  if (error) throw error
}

// ---- Packaging ----

export async function listPackagingSessions(batchId) {
  const { data, error } = await supabase
    .from('packaging_sessions')
    .select('*, packaging_do_checks(*)')
    .eq('batch_id', batchId)
    .order('package_date')
    .order('created_at')
  if (error) throw error
  return data
}

// Totals per batch for the Packaging list.
export async function listPackagingTotals(batchIds) {
  if (batchIds.length === 0) return []
  const { data, error } = await supabase
    .from('packaging_sessions')
    .select('batch_id, kegs_20, kegs_30, kegs_50, cubes')
    .in('batch_id', batchIds)
  if (error) throw error
  return data
}

export async function upsertPackagingSession(session) {
  const { id, packaging_do_checks, ...fields } = session
  const query = id
    ? supabase.from('packaging_sessions').update(fields).eq('id', id)
    : supabase.from('packaging_sessions').insert(fields)
  const { data, error } = await query.select().single()
  if (error) throw error
  return data
}

export async function deletePackagingSession(id) {
  const { error } = await supabase.from('packaging_sessions').delete().eq('id', id)
  if (error) throw error
}

export async function addDoCheck(check) {
  const { error } = await supabase.from('packaging_do_checks').insert(check)
  if (error) throw error
}

export async function deleteDoCheck(id) {
  const { error } = await supabase.from('packaging_do_checks').delete().eq('id', id)
  if (error) throw error
}

// ---- Tank additions (dry hops etc., added in the cellar) ----

export const BIOFINE = 'Biofine Clear A3'

// Seeds a batch's tank checklist from the recipe's non-yeast fermenter additions,
// sized for the whole batch.
async function createTankAdditions(batchId, recipe, batchVolumeL) {
  const yeast = await yeastNames()
  const rows = (recipe.recipe_fermenter_additions ?? [])
    .filter((f) => f.item_name && !yeast.has(f.item_name))
    .map((f, i) => ({
      batch_id: batchId,
      item_name: f.item_name,
      planned_qty: f.qty_g_per_l != null ? f.qty_g_per_l * batchVolumeL : null,
      timing_note: f.timing_notes ?? null,
      sort_order: f.sort_order ?? i,
    }))
  // Biofine is a recipe field (mL per litre), dosed in the FV before transfer to the BBT.
  // mL is logged as grams (Unleashed counts it in kg, about 1 g/mL).
  if (Number(recipe.biofine_ml_per_l) > 0) {
    rows.push({ batch_id: batchId, item_name: BIOFINE, planned_qty: Number(recipe.biofine_ml_per_l) * batchVolumeL, timing_note: 'Before transfer', sort_order: 900 })
  }
  if (rows.length === 0) return
  const { error } = await supabase.from('tank_additions').insert(rows)
  if (error) throw error
}

// Dry hops and other fermenter additions are always sized for the batch's TARGET volume
// (turns × turn volume), never the actual knockout: a 100 HL batch gets the same dry hop
// whether it yielded 9,782 L or 10,231 L. Older batches without a turn volume use 25 HL turns.
export const targetVolumeL = (batch) =>
  Number(batch.target_volume_l) || (Number(batch.turn_volume_l) * Number(batch.turn_quantity)) || (Number(batch.turn_quantity) * 2500) || Number(batch.brewhouse_yield_l) || 0

// For a batch with no tank checklist (e.g. imported from the brew sheets): seed it from the
// recipe's fermenter additions, sized for the batch's target volume. KO-timed lines are left
// out (they went in at knockout).
export async function loadTankAdditionsFromRecipe(batch) {
  if (!batch.recipe_id) return 0
  const recipe = await getRecipe(batch.recipe_id)
  const { data: b } = await supabase.from('batches').select('target_volume_l, turn_volume_l, turn_quantity, brewhouse_yield_l').eq('id', batch.id).single()
  const vol = targetVolumeL(b ?? batch)
  const notKo = { ...recipe, recipe_fermenter_additions: (recipe.recipe_fermenter_additions ?? []).filter((f) => !/^(ko|knock ?out|dip ?hop)/i.test(f.timing_notes ?? '')) }
  await createTankAdditions(batch.id, notKo, vol)
  return notKo.recipe_fermenter_additions.length
}

export async function listTankAdditions(batchId) {
  const { data, error } = await supabase
    .from('tank_additions')
    .select('*')
    .eq('batch_id', batchId)
    .order('sort_order')
    .order('created_at')
  if (error) throw error
  return data
}

export async function saveTankAddition(addition) {
  const { id, ...fields } = addition
  const query = id
    ? supabase.from('tank_additions').update(fields).eq('id', id)
    : supabase.from('tank_additions').insert(fields)
  const { error } = await query
  if (error) throw error
}

export async function deleteTankAddition(id) {
  const { error } = await supabase.from('tank_additions').delete().eq('id', id)
  if (error) throw error
}

// Batches started before the Cellar checklist existed have their dry hops (non-yeast
// fermenter additions) on the brew-day turns. Move them to the tank checklist, totalled
// across turns, and take them off the brew sheet so nothing is counted twice. Safe to
// call every time: once moved there's nothing left to move.
const movesInFlight = new Map()
export function moveFermenterAdditionsToTank(batchId) {
  // One move per batch at a time, so opening the tank twice quickly can't double up.
  if (!movesInFlight.has(batchId)) {
    movesInFlight.set(batchId, doMoveFermenterAdditions(batchId).finally(() => movesInFlight.delete(batchId)))
  }
  return movesInFlight.get(batchId)
}

async function doMoveFermenterAdditions(batchId) {
  const { data: runs, error } = await supabase
    .from('brew_runs')
    .select('id, brew_run_ingredients(id, section, item_name, planned_qty, timing_note, sort_order)')
    .eq('batch_id', batchId)
  if (error) throw error
  const yeast = await yeastNames()
  const rows = runs.flatMap((r) => r.brew_run_ingredients ?? []).filter((i) => i.section === 'fermenter' && !yeast.has(i.item_name))
  if (rows.length === 0) return
  const byItem = new Map()
  for (const r of rows) {
    const key = `${r.item_name}|${r.timing_note ?? ''}`
    const t = byItem.get(key) ?? { batch_id: batchId, item_name: r.item_name, planned_qty: 0, timing_note: r.timing_note ?? null, sort_order: r.sort_order ?? 0 }
    t.planned_qty += Number(r.planned_qty) || 0
    byItem.set(key, t)
  }
  // If the checklist was already seeded (e.g. the tank opened twice at once), don't add it again.
  const { count, error: cErr } = await supabase
    .from('tank_additions')
    .select('id', { count: 'exact', head: true })
    .eq('batch_id', batchId)
    .not('planned_qty', 'is', null)
  if (cErr) throw cErr
  if (!count) {
    const { error: insErr } = await supabase.from('tank_additions').insert([...byItem.values()])
    if (insErr) throw insErr
  }
  const { error: delErr } = await supabase.from('brew_run_ingredients').delete().in('id', rows.map((r) => r.id))
  if (delErr) throw delErr
}

// True if another batch already uses this batch number.
export async function batchNumberTaken(number, exceptId) {
  const { data, error } = await supabase.from('batches').select('id').eq('batch_number', String(number)).neq('id', exceptId).limit(1)
  if (error) throw error
  return data.length > 0
}

// Recipe lines naming an ingredient that isn't in Unleashed yet (allowed while writing a
// recipe, but the recipe can't be brewed until it's there).
export function missingIngredients(recipe, ingredients) {
  const have = new Set(ingredients.map((i) => i.name.toLowerCase()))
  const names = ['recipe_grist_items', 'recipe_water_additions', 'recipe_kettle_additions', 'recipe_whirlpool_additions', 'recipe_fermenter_additions', 'recipe_blend_items']
    .flatMap((k) => recipe?.[k] ?? [])
    .map((l) => l.ingredient_name ?? l.additive_name ?? l.item_name)
    .filter((n) => n && !have.has(n.toLowerCase()))
  return [...new Set(names)]
}

// Yeast generations: a fresh pitch is gen 0, a repitch is the source batch's gen + 1, up to 5.
export const MAX_YEAST_GEN = 5
export const yeastGen = (batch) => Number(batch?.yeast_generation) || 0
// The batch's yeast: carried over on a repitch, else its fermenter line from the Yeast group.
export function yeastName(batch, ingredients = []) {
  if (batch?.yeast_name) return batch.yeast_name
  const yeasts = new Set(ingredients.filter((i) => /yeast/i.test(i.unleashed_group ?? '')).map((i) => i.name))
  const lines = (batch?.brew_runs ?? []).flatMap((r) => r.brew_run_ingredients ?? []).filter((i) => i.section === 'fermenter')
  return lines.find((i) => yeasts.has(i.item_name))?.item_name ?? null
}

// Batches in tanks that yeast could be repitched from (not this one).
export async function listRepitchSources(excludeId) {
  const { data, error } = await supabase
    .from('batches')
    .select('id, batch_number, beer_style, status, yeast_generation, yeast_name, tanks(name, tank_type), brew_runs(brew_run_ingredients(section, item_name))')
    .in('status', ['fermenting', 'chilling', 'conditioning'])
    .neq('id', excludeId)
  if (error) throw error
  return data.filter((b) => b.tanks && b.tanks.tank_type !== 'BBT')
}

// Yeast bank: harvested kegs still holding yeast, oldest first.
export async function listYeastBank() {
  const { data, error } = await supabase
    .from('yeast_bank')
    .select('*, batches!yeast_bank_source_batch_id_fkey(batch_number, beer_style, tanks(name))')
    .is('emptied_on', null)
    .gt('kegs_left', 0)
    .order('harvested_on')
  if (error) throw error
  return data
}

// Harvest from a batch into kegs: banked at the gen it will pitch as (the batch's gen + 1).
export async function harvestYeast(batch, { kegs, harvestedOn, notes, yeast }) {
  const { error } = await supabase.from('yeast_bank').insert({
    source_batch_id: batch.id, yeast_name: yeast ?? null, generation: yeastGen(batch) + 1,
    harvested_on: harvestedOn, kegs, kegs_left: kegs, notes: notes || null,
  })
  if (error) throw error
}

// Take kegs from (or, with a negative count, give them back to) a bank entry.
export async function takeFromYeastBank(id, kegs) {
  const { data: e, error } = await supabase.from('yeast_bank').select('kegs, kegs_left').eq('id', id).single()
  if (error) throw error
  const left = Math.min(Number(e.kegs), Math.max(0, Number(e.kegs_left) - kegs))
  const { error: e2 } = await supabase.from('yeast_bank').update({ kegs_left: left, emptied_on: left > 0 ? null : new Date().toLocaleDateString('en-CA') }).eq('id', id)
  if (e2) throw e2
}

// A repitch line removed on the brew sheet: give any bank kegs back, back to a fresh pitch.
export async function undoRepitch(batchId) {
  const { data: b, error } = await supabase.from('batches').select('yeast_bank_id, yeast_bank_kegs').eq('id', batchId).single()
  if (error) throw error
  if (b.yeast_bank_id && Number(b.yeast_bank_kegs) > 0) await takeFromYeastBank(b.yeast_bank_id, -Number(b.yeast_bank_kegs))
  await upsertBatch({ id: batchId, yeast_generation: null, yeast_source_batch_id: null, yeast_name: null, yeast_bank_id: null, yeast_bank_kegs: null })
}

export async function tipYeast(id) {
  const { error } = await supabase.from('yeast_bank').update({ kegs_left: 0, emptied_on: new Date().toLocaleDateString('en-CA') }).eq('id', id)
  if (error) throw error
}
