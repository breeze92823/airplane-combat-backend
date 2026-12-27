// The eight jets, the upgrades and pilot levels. Everything is bought with Cash earned by playing.
// A jet is a sidegrade: what it gains somewhere it gives up elsewhere, plus one power of its own.
//   hp; speed: times the boost speed; turn: times the turn rate; tank: times the boost tank;
//   gun: times the bullet damage; missiles carried; reload: times the reload time
export const JETS = [
  { id: 'sparrow', name: 'Sparrow', role: 'All-rounder', price: 0, level: 1, hp: 100, speed: 1, turn: 1, tank: 1, gun: 1, missiles: 2, reload: 1, power: 'repair', about: 'Starts repairing 2 s sooner' },
  { id: 'wasp', name: 'Wasp', role: 'Agile', price: 1200, level: 2, hp: 88, speed: 0.97, turn: 1.14, tank: 1, gun: 0.97, missiles: 2, reload: 1, power: 'slip', about: 'A barrel roll shakes off locks and missiles' },
  { id: 'bolt', name: 'Bolt', role: 'Fast', price: 7500, level: 6, hp: 92, speed: 1.16, turn: 0.94, tank: 1.2, gun: 0.97, missiles: 2, reload: 1, power: 'rush', about: 'A takedown fills the boost tank' },
  { id: 'rhino', name: 'Rhino', role: 'Tank', price: 18000, level: 10, hp: 125, speed: 0.93, turn: 0.9, tank: 0.9, gun: 1, missiles: 2, reload: 1.1, power: 'plate', about: 'Missiles do a third less damage' },
  { id: 'hydra', name: 'Hydra', role: 'Missiles', price: 40000, level: 16, hp: 95, speed: 0.98, turn: 0.96, tank: 1, gun: 0.85, missiles: 4, reload: 0.85, power: 'eye', about: 'Locks on a third faster' },
  { id: 'ghost', name: 'Ghost', role: 'Stealth', price: 90000, level: 24, hp: 86, speed: 1.03, turn: 1.03, tank: 1, gun: 1, missiles: 2, reload: 1, power: 'veil', about: 'Others need twice as long to lock on' },
  { id: 'guardian', name: 'Guardian', role: 'Support', price: 150000, level: 32, hp: 112, speed: 0.97, turn: 0.97, tank: 1, gun: 0.95, missiles: 2, reload: 1, power: 'mend', about: 'Repairs friends and duplicates close by' },
  { id: 'nova', name: 'Nova', role: 'Prototype', price: 250000, level: 40, hp: 94, speed: 1.06, turn: 1.05, tank: 1.1, gun: 0.98, missiles: 2, reload: 1, power: 'cool', about: 'A takedown cools the guns and reloads a missile' },
]
export const jetOf = (id) => JETS.find((j) => j.id === id) ?? JETS[0]

// Ten levels each, shared by all jets. All ten together: MAX_UPGRADE better, no more.
export const UPGRADES = [
  { id: 'engine', name: 'Engine', about: 'Turns faster' },
  { id: 'guns', name: 'Guns', about: 'More damage' },
  { id: 'missiles', name: 'Missiles', about: 'Reload faster' },
  { id: 'armour', name: 'Armour', about: 'More health' },
  { id: 'boost', name: 'Boost', about: 'Lasts longer' },
]
export const UPGRADE_LEVELS = 10
export const MAX_UPGRADE = 0.15
export const upgradePrice = (level) => Math.round((400 * 1.45 ** level) / 10) * 10 // from `level` to the next

// The numbers a pilot fights with. up: { engine: 0..10, ... }
export function kitOf(jetId, up = {}) {
  const j = jetOf(jetId)
  const k = (id) => (Math.min(UPGRADE_LEVELS, Math.max(0, up[id] | 0)) / UPGRADE_LEVELS) * MAX_UPGRADE
  return {
    power: j.power,
    hp: Math.round(j.hp * (1 + k('armour'))),
    speed: j.speed,
    turn: j.turn * (1 + k('engine')),
    tank: j.tank * (1 + k('boost')),
    gun: j.gun * (1 + k('guns')),
    missiles: j.missiles,
    reload: j.reload / (1 + k('missiles')),
  }
}
export const POWERS = { repair: 2, plate: 2 / 3, eye: 2 / 3, veil: 2, mend: { range: 180, hp: 6 } } // s, times, times, times, m and hp/s

// XP is all Cash ever earned. Total XP that level n (from 1) needs.
export const MAX_LEVEL = 50
export const xpFor = (n) => Math.round((250 * (n - 1) ** 1.9) / 10) * 10
export function levelOf(xp) {
  let n = 1
  while (n < MAX_LEVEL && xp >= xpFor(n + 1)) n++
  return n
}
