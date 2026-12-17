// Suggested cubes / kegs split for a brew, from the sales forecast and stock on hand (used when
// booking a brew and when adding packaging to a booking later).
import { loadForecast, forecastIndex, suggestPackSplit, YIELD } from './forecast'
import { listStock, stockByBeer } from './stock'
import { loadSkuEfficiency } from './efficiency'
import { LITRES_PER_PALLET } from './packaging'

export async function loadPackDemand() {
  const [f, st, effFor] = await Promise.all([loadForecast(), listStock(), loadSkuEfficiency().catch(() => () => null)])
  return { fc: forecastIndex(f), stock: stockByBeer(st), weeks: f.coverWeeks, effFor }
}

export function suggestPack({ demand, beerName, recipeName, batchL, packDate }) {
  if (!demand || !packDate) return null
  // Packaged litres from this beer's average overall efficiency (last 12 months), else the usual yield.
  const eff = demand.effFor(beerName) ?? (recipeName ? demand.effFor(recipeName) : null)
  const useEff = eff && eff.n >= 2
  const packagedL = batchL * (useEff ? eff.overall : YIELD)
  const args = { fc: demand.fc, stock: demand.stock, packDate, packagedL }
  // The forecast may name the beer as the recipe does ("Pale Ale") or as the schedule ("Pale").
  const sp = suggestPackSplit({ ...args, beer: beerName }) ?? (recipeName ? suggestPackSplit({ ...args, beer: recipeName }) : null)
  if (!sp) return null
  const pallets = Math.floor(sp.cubesL / LITRES_PER_PALLET + 0.25) // whole pallets, rounding down unless nearly full
  const kegs = Math.max(0, Math.floor((packagedL - pallets * LITRES_PER_PALLET) / 50))
  return { ...sp, pallets, kegs, packagedL, packDate, eff: useEff ? eff : null }
}
