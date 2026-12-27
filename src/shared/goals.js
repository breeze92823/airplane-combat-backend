// Daily and weekly missions and the daily reward. Everybody gets the same ones; days are the
// server's (UTC), weeks start on Monday. `stat` is what the server counts.
const goal = (stat, n, cash, text) => ({ stat, n, cash, text })
const EASY = [
  goal('downs', 5, 300, 'Take down 5 jets'), goal('minutes', 10, 300, 'Fly for 10 minutes'),
  goal('assists', 2, 300, 'Get 2 assists'), goal('targets', 4, 300, 'Shoot 4 balloons, tanks or crates'),
  goal('smash', 15, 300, 'Destroy 15 houses, cranes, ships or the like'),
]
const SKILL = [
  goal('missiles', 4, 500, 'Take down 4 jets with missiles'), goal('stunts', 3, 500, 'Fly 3 stunt routes'),
  goal('streak3', 2, 500, 'Reach a streak of 3 twice'), goal('close', 6, 500, 'Survive 6 close calls'),
  goal('combo5', 2, 500, 'Make a destruction combo of 5 twice'),
]
const FIGHT = [
  goal('bounties', 1, 600, 'Collect a bounty'), goal('streak5', 1, 600, 'Reach a streak of 5'),
  goal('guns', 6, 600, 'Take down 6 jets with guns'), goal('payback', 2, 600, 'Get 2 paybacks'),
  goal('giants', 1, 600, 'Bring down a giant: a ship, an arch or a lighthouse'),
]
const POOLS = [EASY, SKILL, FIGHT]
export const WEEKLY = [
  goal('downs', 60, 2500, 'Take down 60 jets'), goal('minutes', 90, 2500, 'Fly for 90 minutes'),
  goal('bosses', 3, 3000, 'Bring down the airship 3 times'), goal('missiles', 25, 2500, 'Take down 25 jets with missiles'),
  goal('stunts', 15, 2000, 'Fly 15 stunt routes'),
  goal('smash', 200, 2000, 'Destroy 200 things'),
]
export const DAILY_CASH = [300, 400, 500, 650, 800, 1000, 2000]
// The three of a day. rolls: how often each was swapped (once a day at most, for one of them).
export const dailyGoals = (day, rolls = [0, 0, 0]) => POOLS.map((pool, i) => pool[(day * (i + 1) + i + (rolls[i] ? 1 : 0)) % pool.length])
export const weekOf = (day) => Math.floor((day + 3) / 7) // day 0 was a Thursday
