/* Aha moments (07 — 情绪动线）: the three firsts that matter in
   this app — first connected call, first successful translation,
   first contact added. Each fires exactly once: the "first" itself
   is judged from real server data at the moment it happens (call
   log / contact list), and this module only remembers that the
   moment was already celebrated, so it never repeats. Storage is
   localStorage, guarded like the chat-translate flags — a private
   browsing failure simply means the moment can fire again, never
   that the app breaks. */

export type AhaKind = "call" | "translation" | "contact";

const key = (kind: AhaKind) => `yl-aha-${kind}`;

export function ahaSeen(kind: AhaKind): boolean {
  try {
    return window.localStorage.getItem(key(kind)) === "1";
  } catch {
    return false;
  }
}

/* Marks the moment as celebrated. Returns true only for the call
   that actually claims it, so two racing checks can't both fire. */
export function ahaClaim(kind: AhaKind): boolean {
  if (ahaSeen(kind)) return false;
  try {
    window.localStorage.setItem(key(kind), "1");
  } catch {
    /* best-effort, same rule as every local flag in this app */
  }
  return true;
}
