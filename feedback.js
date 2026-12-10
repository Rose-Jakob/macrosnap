// Feedback from friends + anonymous usage counts, sent to Jakob's own free Google Apps Script
// inbox (see apps-script/Code.gs). Meals, photos and goals are never sent.

export const VERSION = "1.4";

// The inbox address. Filled in once the Apps Script is deployed; a share link with ?fb=<id>
// or the owner setup on Jakob's phone can also provide it.
const BUILT_IN = "https://script.google.com/macros/s/AKfycbwDnVTphVxUHCwsuJnwfQi_Dd42WIhIhlSDxn24FMr0i2vvjNRlrmOGFQbzwBdqPHk/exec";

const get = (k, d) => {
  try {
    return JSON.parse(localStorage.getItem(k)) ?? d;
  } catch {
    return d;
  }
};
const put = (k, v) => localStorage.setItem(k, JSON.stringify(v));
const rid = () =>
  crypto.randomUUID
    ? crypto.randomUUID()
    : Date.now().toString(36) + Math.random().toString(36).slice(2);

// A share link like ...macrosnap/?fb=AKfy... carries the inbox address to friends.
const fromLink = new URLSearchParams(location.search).get("fb");
if (fromLink && /^[\w-]{20,}$/.test(fromLink))
  put("ms.fb.url", `https://script.google.com/macros/s/${fromLink}/exec`);

export const inboxUrl = () => get("ms.fb.url", "") || BUILT_IN;
export const setInboxUrl = (u) => put("ms.fb.url", u);
export const inboxId = () =>
  (inboxUrl().match(/\/s\/([\w-]+)\/exec/) || [])[1] || "";

/** Anonymous id for this phone: random, not linked to a name, a Google account or the device. */
export function userId() {
  let id = get("ms.uid", "");
  if (!id) put("ms.uid", (id = rid()));
  return id;
}

export const statsOn = () => !get("ms.stats.off", false);
export const setStatsOn = (on) => put("ms.stats.off", !on);

export const ownerCode = () => get("ms.fb.owner", "");
export const setOwnerCode = (c) => put("ms.fb.owner", c);
export const newOwnerCode = () => rid().replace(/-/g, "");

export const myName = () => get("ms.fb.name", "");
export const setMyName = (n) => put("ms.fb.name", n);

// ---------------------------------------------------------------- transport

async function call(body, url = inboxUrl()) {
  if (!url)
    throw Object.assign(new Error("Inbox not set up yet"), { notReady: true });
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 25000);
  let res;
  try {
    // Plain-text body: a "simple" request, so no CORS preflight (Apps Script can't answer one).
    res = await fetch(url, {
      method: "POST",
      body: JSON.stringify(body),
      signal: ctl.signal,
      redirect: "follow",
    });
  } catch (e) {
    throw Object.assign(new Error("No connection"), { network: true });
  } finally {
    clearTimeout(timer);
  }
  let data;
  try {
    data = await res.json();
  } catch {
    throw new Error(
      "The inbox didn't answer properly. Is the web app deployed with access for Anyone?",
    );
  }
  if (!data.ok) throw new Error(data.error || "Inbox error");
  return data;
}

// ---------------------------------------------------------------- friends: send feedback

/** Feedback this phone has sent (kept locally so friends see what happened with it). */
export const sentItems = () => get("ms.fb.sent", []);
const queue = () => get("ms.fb.queue", []);

export async function sendFeedback({ name, rating, likes, dislikes, change }) {
  const item = {
    action: "feedback",
    id: rid(),
    time: new Date().toISOString(),
    user: userId(),
    name: (name || "").trim(),
    rating,
    likes: likes.trim(),
    dislikes: dislikes.trim(),
    change: change.trim(),
    version: VERSION,
  };
  put("ms.fb.sent", [
    {
      id: item.id,
      time: item.time,
      rating,
      likes: item.likes,
      dislikes: item.dislikes,
      change: item.change,
      status: "sending",
    },
    ...sentItems(),
  ]);
  put("ms.fb.queue", [...queue(), item]);
  await flushQueue();
  return sentItems()[0].status !== "sending";
}

/** Sends feedback that couldn't go out yet (offline, or inbox not set up). Safe to call often. */
export async function flushQueue() {
  const q = queue();
  if (!q.length || !inboxUrl()) return;
  const left = [];
  for (const item of q) {
    try {
      await call(item);
      setSentStatus(item.id, "new");
    } catch (e) {
      if (e.network || e.notReady) {
        left.push(...q.slice(q.indexOf(item)));
        break;
      }
      setSentStatus(item.id, "failed"); // the inbox refused it: don't retry forever
    }
  }
  put("ms.fb.queue", left);
}

function setSentStatus(id, status) {
  put(
    "ms.fb.sent",
    sentItems().map((s) => (s.id === id ? { ...s, status } : s)),
  );
}

/** Pulls the owner's verdict (useful / done …) for this phone's feedback. */
export async function refreshMine() {
  if (!sentItems().some((s) => s.status !== "sending")) return;
  try {
    const { items } = await call({ action: "mine", user: userId() });
    const byId = Object.fromEntries(items.map((i) => [i.id, i.status]));
    put(
      "ms.fb.sent",
      sentItems().map((s) => (byId[s.id] ? { ...s, status: byId[s.id] } : s)),
    );
  } catch {}
}

// ---------------------------------------------------------------- anonymous usage counts

export async function sendStats(snapshot) {
  if (!statsOn() || !inboxUrl()) return;
  const last = get("ms.stats.last", { day: "", at: 0, sig: "" });
  const sig = JSON.stringify(snapshot);
  // At most every 2 hours, unless the day changed or the numbers changed.
  if (
    last.day === snapshot.day &&
    (last.sig === sig || Date.now() - last.at < 2 * 3600e3)
  )
    return;
  try {
    await call({
      action: "stats",
      user: userId(),
      version: VERSION,
      ...snapshot,
    });
    put("ms.stats.last", { day: snapshot.day, at: Date.now(), sig });
  } catch {}
}

// ---------------------------------------------------------------- owner (Jakob)

export async function claimInbox(url, code) {
  let data;
  try {
    data = await call({ action: "claim", code }, url);
  } catch (e) {
    if (e.network)
      throw new Error(
        "Google didn't let MacroSnap in. In the script: Deploy → Manage deployments → pencil icon → set Who has access to Anyone (not Only myself) → Deploy. Then tap Connect again.",
      );
    throw e;
  }
  setInboxUrl(url);
  setOwnerCode(code);
  return data;
}

export const listInbox = () => call({ action: "list", code: ownerCode() });
export const markItem = (id, status) =>
  call({ action: "mark", code: ownerCode(), id, status });

export function shareLink() {
  const base = location.origin + location.pathname.replace(/index\.html$/, "");
  const id = inboxId();
  return id && !BUILT_IN ? `${base}?fb=${id}` : base;
}
