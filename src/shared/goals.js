// Daily and weekly missions and the daily reward. Everybody gets the same ones; days are the
// server's (UTC), weeks start on Monday. `stat` is what the server counts.
const goal = (stat, n, cash, text) => ({ stat, n, cash, text })
const EASY = [
  goal('downs', 5, 300, 'Take down 5 jets'), goal('rounds', 2, 300, 'Finish 2 rounds'),
  goal('assists', 2, 300, 'Get 2 assists'), goal('targets', 4, 300, 'Shoot 4 balloons, tanks or crates'),
]
const SKILL = [
  goal('missiles', 4, 500, 'Take down 4 jets with missiles'), goal('stunts', 3, 500, 'Fly 3 stunt routes'),
  goal('streak3', 2, 500, 'Reach a streak of 3 twice'), goal('close', 6, 500, 'Survive 6 close calls'),
]
const ROUND = [
  goal('wins', 1, 600, 'Win a round'), goal('rush', 3, 600, 'Take down 3 jets in the Final Rush'),
  goal('podium', 3, 600, 'Finish in the top 3 three times'), goal('payback', 2, 600, 'Get 2 paybacks'),
]
const POOLS = [EASY, SKILL, ROUND]
export const WEEKLY = [
  goal('downs', 60, 2500, 'Take down 60 jets'), goal('rounds', 20, 2500, 'Finish 20 rounds'),
  goal('wins', 5, 3000, 'Win 5 rounds'), goal('missiles', 25, 2500, 'Take down 25 jets with missiles'),
  goal('stunts', 15, 2000, 'Fly 15 stunt routes'),
]
export const DAILY_CASH = [300, 400, 500, 650, 800, 1000, 2000]
// The three of a day. rolls: how often each was swapped (once a day at most, for one of them).
export const dailyGoals = (day, rolls = [0, 0, 0]) => POOLS.map((pool, i) => pool[(day * (i + 1) + i + (rolls[i] ? 1 : 0)) % pool.length])
export const weekOf = (day) => Math.floor((day + 3) / 7) // day 0 was a Thursday
