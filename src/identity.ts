import { GAME_SLUG } from "./constants.js";

// Who a player is, asked from Bloxity with the token their browser sent. Nothing else a client says
// about itself counts. The token is never logged.

export interface Identity {
  id: string; // Bloxity user id
  name: string; // "" when Bloxity gave none
  carriedFrom: string[]; // guests this browser played as before signing in
}
// refused: not a valid token, the player is a guest. down: nobody could tell, ask again later.
export type Verdict = { status: "ok"; who: Identity } | { status: "refused" } | { status: "down" };

const TIMEOUT_MS = 5000;
const apiUrl = () => (process.env.BLOXITY_API_URL || "https://api.bloxity.io").replace(/\/+$/, "");
const isId = (x: unknown): x is string => typeof x === "string" && /^[\w:.-]{1,80}$/.test(x);

export async function verifyToken(token: string): Promise<Verdict> {
  try {
    const res = await fetch(`${apiUrl()}/v1/auth/game-token/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ gameSlug: GAME_SLUG }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) {
      if (res.status === 401 || res.status === 403) return { status: "refused" };
      console.warn(`[identity] Bloxity answered ${res.status}`);
      return { status: "down" };
    }
    const body: any = await res.json();
    if (body?.valid === false) return { status: "refused" };
    const user = body?.user;
    if (!isId(user?._id)) {
      console.warn("[identity] Bloxity's answer has no usable user id");
      return { status: "down" };
    }
    const name = [user.displayName, user.username].find((n) => typeof n === "string" && n.trim()) ?? "";
    const carriedFrom = (Array.isArray(body.carriedFrom) ? body.carriedFrom : []).filter((x: unknown) => isId(x) && x !== user._id).slice(0, 5);
    return { status: "ok", who: { id: user._id, name, carriedFrom } };
  } catch (err) {
    console.warn("[identity] could not ask Bloxity:", (err as Error)?.name);
    return { status: "down" };
  }
}
