// Things to reach over weeks: mastery of each jet, the monthly Flight Log, prestige. All free.
import { LOOKS } from './looks.js'

// Mastery: the points made with a jet. Tier n needs masteryFor(n) in all.
export const MASTERY_TIERS = 10
export const masteryFor = (n) => Math.round((600 * n ** 1.7) / 50) * 50
export function masteryTier(points) {
  let n = 0
  while (n < MASTERY_TIERS && points >= masteryFor(n + 1)) n++
  return n
}
// What a tier gives: Cash, the jet's own paint at 5, its title at 10.
export const masteryGain = (jet, n) => (n === 5 ? { look: `p-m-${jet}` } : n === 10 ? { look: `n-m-${jet}` } : { cash: 100 + n * 50 })

// The Flight Log: 40 steps a month, each LOG_STEP Cash earned by playing. No paid lane.
export const LOG_TIERS = 40
export const LOG_STEP = 1500
export const monthOf = (ms) => { const d = new Date(ms); return d.getUTCFullYear() * 12 + d.getUTCMonth() }
export const logSet = (month) => month % 3
export const logTier = (earned) => Math.min(LOG_TIERS, Math.floor(earned / LOG_STEP))
export function logGain(month, n) {
  const item = { 10: 'title', 25: 'trail', 40: 'paint' }[n]
  if (item) return { look: LOOKS.find((l) => l.kind === item && l.earned === 'log' && l.set === logSet(month)).id }
  return n % 5 === 0 ? { crates: 1 } : { cash: 100 + n * 10 }
}
// Can this cosmetic be bought now?
export const onSale = (l, month) => !l.earned || (l.earned === 'log' && l.set !== logSet(month))

export const PRESTIGE = { most: 5, cash: 0.1 } // times, and so much more Cash each time
