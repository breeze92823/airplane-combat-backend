import { GAME_SLUG } from "./constants.js";

// Bloxity runs events on the game by itself. We tell it once what an event may change (the knobs) and then
// follow the values it sets. Off without the hosting's token. Knob keys are for good once deployed.

type Value = number | string;
interface Knob { key: string; label: string; describe: string; type: "multiplier" | "number" | "color" | "choice"; group: "reward" | "look" | "rules"; default: Value; min?: number; max?: number; step?: number; options?: string[]; role?: string; visible?: boolean; tags: string[] }
const color = (key: string, label: string, describe: string): Knob => ({ key, label, describe, type: "color", group: "look", default: "", role: key, tags: ["any", "winter", "halloween", "summer", "festive"] });
export const KNOBS: Knob[] = [
  { key: "coinsMultiplier", label: "Cash", describe: "Multiplies all Cash earned by playing. Pilot levels follow Cash, so they rise faster too.", type: "multiplier", group: "reward", default: 1, min: 1, max: 3, step: 0.5, role: "coins", visible: true, tags: ["generous", "any", "weekend"] },
  color("skyColor", "Sky colour", "Colour of the sky high up."),
  color("fogColor", "Haze colour", "Colour of the horizon and the far haze."),
  color("lightTint", "Light tint", "Tints the sunlight on everything."),
  { key: "fogDensity", label: "Haze", describe: "How thick the haze is. At 1 other jets show up late.", type: "number", group: "look", default: 0, min: 0, max: 1, step: 0.1, role: "fogDensity", tags: ["spooky", "halloween", "winter"] },
  { key: "lightIntensity", label: "Light", describe: "How bright the sun is.", type: "number", group: "look", default: 1, min: 0.4, max: 1.4, step: 0.1, role: "lightIntensity", tags: ["any", "spooky", "summer"] },
  { key: "weather", label: "Weather", describe: "What falls from the sky. Only looks.", type: "choice", group: "look", default: "none", options: ["none", "snow", "rain", "leaves", "confetti", "petals", "embers"], role: "weather", tags: ["festive", "winter", "christmas", "halloween", "summer"] },
  { key: "timeOfDay", label: "Time of day", describe: "Day, sunset or night over every map.", type: "choice", group: "look", default: "day", options: ["day", "sunset", "night"], role: "timeOfDay", tags: ["any", "cozy", "spooky"] },
  { key: "moveSpeed", label: "Jet speed", describe: "How fast every jet flies.", type: "number", group: "rules", default: 1, min: 0.8, max: 1.5, step: 0.1, role: "moveSpeed", visible: true, tags: ["chaotic", "weekend", "any"] },
  { key: "gravity", label: "Gravity", describe: "Gravity while walking on the own base: lower means higher jumps.", type: "number", group: "rules", default: 1, min: 0.5, max: 1, step: 0.1, role: "gravity", visible: true, tags: ["chaotic", "any"] },
  { key: "missileReload", label: "Missile reload", describe: "Times the reload time of missiles. 0.5 means twice as many missiles in the air.", type: "number", group: "rules", default: 1, min: 0.5, max: 1, step: 0.1, visible: true, tags: ["chaotic", "competitive", "weekend"] },
  { key: "bossChance", label: "Boss airship", describe: "How much more often the boss airship comes: every fifth round at 1, every second or third at 2 and 3.", type: "number", group: "rules", default: 1, min: 1, max: 3, step: 1, visible: true, tags: ["harder", "festive", "weekend"] },
];
const defaults = () => Object.fromEntries(KNOBS.map((k) => [k.key, k.default])) as Record<string, any>;
let values = defaults();
let version: unknown = null;
const listeners = new Set<() => void>();

export const knobValues = () => values;
export function onKnobsChange(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
// Whatever arrives, only values inside the declared ranges get through.
export function applyKnobs(raw: any) {
  const next = defaults();
  for (const k of KNOBS) {
    const v = raw?.[k.key];
    if (k.type === "choice") { if (k.options.includes(v)) next[k.key] = v; }
    else if (k.type === "color") { if (typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v)) next[k.key] = v; }
    else if (typeof v === "number" && Number.isFinite(v)) next[k.key] = Math.min(k.max, Math.max(k.min, v));
  }
  if (JSON.stringify(next) === JSON.stringify(values)) return;
  values = next;
  for (const fn of listeners) fn();
}

export function startEvents() {
  const { BLOXITY_REPORT_TOKEN: token, BLOXITY_GAME_ID: id } = process.env;
  if (!token || !id) return;
  const base = `${(process.env.BLOXITY_API_URL || "https://api.bloxity.io").replace(/\/+$/, "")}/v1/game-events/hosted/${id}`;
  const slug = process.env.BLOXITY_GAME_SLUG || GAME_SLUG;
  const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
  const later = (fn: () => void, s: number) => setTimeout(fn, s * 1000).unref();
  async function declare() {
    try {
      const res = await fetch(`${base}/declare`, { method: "POST", headers, body: JSON.stringify({ gameSlug: slug, knobs: KNOBS }), signal: AbortSignal.timeout(8000) });
      if (res.status === 401 || res.status === 403) return console.warn(`[events] refused (${res.status}), not asking again`);
      if (!res.ok) throw new Error(String(res.status));
      const body: any = await res.json();
      if (body?.rejected && Object.keys(body.rejected).length) console.warn("[events] rejected:", JSON.stringify(body.rejected));
      void follow();
    } catch (err) {
      console.warn("[events] declare:", (err as Error)?.message);
      later(declare, 30);
    }
  }
  async function follow() {
    let wait = 60;
    try {
      const res = await fetch(`${base}/active?gameSlug=${encodeURIComponent(slug)}`, { headers, signal: AbortSignal.timeout(8000) });
      const body: any = res.ok ? await res.json() : null;
      if (body) {
        wait = Math.max(15, Number(body.pollSeconds) || 60);
        if (body.version !== version) {
          version = body.version;
          applyKnobs(body.knobs);
        }
      }
    } catch {
      // The last values stay.
    }
    later(follow, wait);
  }
  void declare();
}
