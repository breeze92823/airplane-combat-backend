// Cosmetics: seen by everybody, no effect on the fight. Bought with Cash, or found in crates.
// earned: 'video', 'mastery' or 'log': not for sale and never in crates. A Flight Log item is sold in the
// months it is not on the track.
// The order never changes: the place in the list is what goes over the wire and into saves by id.
const look = (kind, id, name, price, level, extra = {}) => ({ kind, id, name, price, level, ...extra })
export const LOOKS = [
  // paint: [main, accent]. Without one a jet wears the colours of its base.
  look('paint', 'p-rose', 'Rose', 600, 1, { colors: ['#ff7bbf', '#ffffff'] }),
  look('paint', 'p-lagoon', 'Lagoon', 600, 1, { colors: ['#17c3c9', '#ff6b3d'] }),
  look('paint', 'p-slate', 'Slate', 900, 3, { colors: ['#5a6478', '#ffb720'] }),
  look('paint', 'p-mint', 'Mint', 1500, 5, { colors: ['#8df0c0', '#24556b'] }),
  look('paint', 'p-ember', 'Ember', 3000, 8, { colors: ['#2a2430', '#ff5a1f'] }),
  look('paint', 'p-arctic', 'Arctic', 6000, 12, { colors: ['#f3f8ff', '#2f8bff'] }),
  look('paint', 'p-midnight', 'Midnight', 12000, 18, { colors: ['#1c2350', '#7cf3ff'] }),
  look('paint', 'p-gold', 'Gold', 40000, 30, { colors: ['#ffc52e', '#fff3c4'] }),
  look('paint', 'p-aurora', 'Aurora', 0, 1, { colors: ['#18d6a3', '#a14bff'], earned: 'video' }),
  // One for each jet, in the order of jets.js: tier 5 of its mastery.
  ...[['Sparrow', '#ff8f5a', '#fff3c4'], ['Wasp', '#ffd400', '#1b1b22'], ['Bolt', '#00c2ff', '#f7ff5a'], ['Rhino', '#7c8a5c', '#e8d9a8'],
    ['Hydra', '#0f7a5a', '#ff5a4a'], ['Ghost', '#d9e2f2', '#5b3fa0'], ['Guardian', '#ffffff', '#ff4f4f'], ['Nova', '#15102a', '#ff2fd0']]
    .map(([n, a, b]) => look('paint', `p-m-${n.toLowerCase()}`, `${n} Master`, 0, 1, { colors: [a, b], earned: 'mastery' })),
  look('paint', 'p-l0', 'Sunset Patrol', 15000, 10, { colors: ['#ff6a3d', '#ffd9a0'], earned: 'log', set: 0 }),
  look('paint', 'p-l1', 'Deep Sea', 15000, 10, { colors: ['#0b4f7a', '#56f0d0'], earned: 'log', set: 1 }),
  look('paint', 'p-l2', 'Cherry Storm', 15000, 10, { colors: ['#c2185b', '#ffe3f0'], earned: 'log', set: 2 }),
  // trail: the contrail's colour, 0..1
  look('trail', 't-sky', 'Sky', 500, 1, { color: [0.45, 0.8, 1] }),
  look('trail', 't-lime', 'Lime', 500, 2, { color: [0.6, 1, 0.35] }),
  look('trail', 't-coral', 'Coral', 1200, 4, { color: [1, 0.5, 0.4] }),
  look('trail', 't-violet', 'Violet', 2500, 9, { color: [0.75, 0.5, 1] }),
  look('trail', 't-gold', 'Gold', 9000, 20, { color: [1, 0.82, 0.25] }),
  look('trail', 't-comet', 'Comet', 0, 1, { color: [1, 0.45, 0.1], earned: 'video' }),
  look('trail', 't-l0', 'Sunset', 6000, 10, { color: [1, 0.62, 0.3], earned: 'log', set: 0 }),
  look('trail', 't-l1', 'Tide', 6000, 10, { color: [0.3, 0.95, 0.85], earned: 'log', set: 1 }),
  look('trail', 't-l2', 'Blossom', 6000, 10, { color: [1, 0.6, 0.8], earned: 'log', set: 2 }),
  // boom: what a jet you take down turns into, and what big things you destroy go up in
  look('boom', 'b-confetti', 'Confetti', 2000, 5),
  look('boom', 'b-fireworks', 'Fireworks', 8000, 14),
  look('boom', 'b-lightning', 'Lightning', 20000, 22),
  // title: under the name
  look('title', 'n-rookie', 'Rookie', 200, 1),
  look('title', 'n-daredevil', 'Daredevil', 2500, 7),
  look('title', 'n-hunter', 'Sky Hunter', 7000, 15),
  look('title', 'n-ace', 'Ace', 25000, 25),
  look('title', 'n-legend', 'Legend', 80000, 40),
  // Tier 10 of each jet's mastery, in the order of jets.js.
  ...['Sparrow', 'Wasp', 'Bolt', 'Rhino', 'Hydra', 'Ghost', 'Guardian', 'Nova'].map((n) => look('title', `n-m-${n.toLowerCase()}`, `${n} Ace`, 0, 1, { earned: 'mastery' })),
  look('title', 'n-l0', 'Sun Chaser', 5000, 10, { earned: 'log', set: 0 }),
  look('title', 'n-l1', 'Wave Rider', 5000, 10, { earned: 'log', set: 1 }),
  look('title', 'n-l2', 'Storm Pilot', 5000, 10, { earned: 'log', set: 2 }),
  look('boom', 'b-bubbles', 'Bubbles', 3500, 8),
  look('boom', 'b-shock', 'Shockwave', 12000, 17),
  look('boom', 'b-nova', 'Golden Nova', 45000, 28),
]
export const LOOK_KINDS = ['paint', 'trail', 'boom', 'title']
export const lookOf = (id) => LOOKS.find((l) => l.id === id)
export const lookIndex = (id) => LOOKS.findIndex((l) => l.id === id) + 1 // 0 = none

// Crates are only ever earned. The chances are shown in the game.
export const CRATE = [
  { chance: 0.62, cash: 400 },
  { chance: 0.28, cash: 1000 },
  { chance: 0.1, look: true, twice: 2000 }, // a cosmetic; Cash when it is already owned
]
