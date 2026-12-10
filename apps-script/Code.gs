/**
 * MacroSnap feedback inbox — a free Google Apps Script web app.
 *
 * It stores your friends' feedback (and anonymous usage counts) in a Google Sheet
 * called "MacroSnap feedback" in YOUR Google Drive. Nobody else can read it:
 * reading and marking feedback needs the owner code, which only your phone has.
 *
 * Setup (once, ~3 minutes, free):
 *   1. Go to https://script.new (signed in with your own Google account)
 *   2. Delete the sample code, paste this whole file, press Save
 *   3. Deploy → New deployment → gear icon → Web app
 *        Execute as: Me      Who has access: Anyone
 *   4. Deploy → Authorize access → choose your account → Advanced → Go to project → Allow
 *   5. Copy the Web app URL (ends in /exec) and paste it in MacroSnap → Feedback → Owner
 *
 * The app never sends meals, photos or your friends' goals here: only the feedback
 * they type, and (if they leave it on) daily counts like "3 meals, 2 by photo".
 */

const FEEDBACK = "Feedback";
const STATS = "Usage";
const FB_HEAD = [
  "id",
  "time",
  "user",
  "name",
  "rating",
  "likes",
  "dislikes",
  "change",
  "version",
  "status",
  "updated",
];
const ST_HEAD = [
  "day",
  "user",
  "meals",
  "photo",
  "text",
  "manual",
  "daysUsed",
  "hasKey",
  "hasPlan",
  "version",
  "updated",
];
const STATUSES = ["new", "useful", "not useful", "done"];
const MAX = 2000;

function doGet() {
  return out({ ok: true, app: "MacroSnap feedback" });
}

function doPost(e) {
  let req;
  try {
    req = JSON.parse(e.postData.contents);
  } catch (err) {
    return out({ ok: false, error: "Bad request" });
  }
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    switch (req.action) {
      case "feedback":
        return out(addFeedback(req));
      case "stats":
        return out(addStats(req));
      case "mine":
        return out(mine(req));
      case "claim":
        return out(claim(req));
      case "list":
        owner(req);
        return out(list());
      case "mark":
        owner(req);
        return out(mark(req));
      default:
        return out({ ok: false, error: "Unknown action" });
    }
  } catch (err) {
    return out({ ok: false, error: String((err && err.message) || err) });
  } finally {
    lock.releaseLock();
  }
}

// ---------------------------------------------------------------- storage

function book() {
  const props = PropertiesService.getScriptProperties();
  let id = props.getProperty("SHEET_ID");
  if (id) {
    try {
      return SpreadsheetApp.openById(id);
    } catch (err) {
      // sheet was deleted: make a new one
    }
  }
  const ss = SpreadsheetApp.create("MacroSnap feedback");
  props.setProperty("SHEET_ID", ss.getId());
  return ss;
}

function sheet(name, head) {
  const ss = book();
  let sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    sh.appendRow(head);
    sh.setFrozenRows(1);
    const first = ss.getSheets()[0];
    if (first.getName() === "Sheet1" && first.getLastRow() === 0)
      ss.deleteSheet(first);
  }
  return sh;
}

function rows(sh) {
  const n = sh.getLastRow();
  if (n < 2) return [];
  return sh.getRange(2, 1, n - 1, sh.getLastColumn()).getValues();
}

const clip = (s, n) => String(s == null ? "" : s).slice(0, n || MAX);
const now = () => new Date().toISOString();

// ---------------------------------------------------------------- friends

function addFeedback(r) {
  const likes = clip(r.likes),
    dislikes = clip(r.dislikes),
    change = clip(r.change);
  if (!likes.trim() && !dislikes.trim() && !change.trim())
    return { ok: false, error: "Empty feedback" };
  const sh = sheet(FEEDBACK, FB_HEAD);
  const id = clip(r.id, 64) || Utilities.getUuid();
  const existing = rows(sh).some((row) => row[0] === id);
  if (!existing) {
    const rating = Math.max(0, Math.min(5, Number(r.rating) || 0));
    sh.appendRow([
      id,
      clip(r.time, 40) || now(),
      clip(r.user, 64),
      clip(r.name, 60),
      rating,
      likes,
      dislikes,
      change,
      clip(r.version, 20),
      "new",
      now(),
    ]);
  }
  return { ok: true, id: id };
}

function addStats(r) {
  const day = clip(r.day, 10);
  const user = clip(r.user, 64);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !user)
    return { ok: false, error: "Bad stats" };
  const sh = sheet(STATS, ST_HEAD);
  const n = (v) => Math.max(0, Math.min(100000, Math.round(Number(v) || 0)));
  const line = [
    day,
    user,
    n(r.meals),
    n(r.photo),
    n(r.text),
    n(r.manual),
    n(r.daysUsed),
    r.hasKey ? 1 : 0,
    r.hasPlan ? 1 : 0,
    clip(r.version, 20),
    now(),
  ];
  const all = rows(sh);
  for (let i = all.length - 1; i >= Math.max(0, all.length - 3000); i--) {
    if (String(all[i][0]) === day && all[i][1] === user) {
      sh.getRange(i + 2, 1, 1, line.length).setValues([line]);
      return { ok: true };
    }
  }
  sh.appendRow(line);
  return { ok: true };
}

function mine(r) {
  const user = clip(r.user, 64);
  if (!user) return { ok: true, items: [] };
  const items = rows(sheet(FEEDBACK, FB_HEAD))
    .filter((row) => row[2] === user)
    .map((row) => ({ id: row[0], status: row[9] }));
  return { ok: true, items: items };
}

// ---------------------------------------------------------------- owner

function claim(r) {
  const props = PropertiesService.getScriptProperties();
  const code = clip(r.code, 100);
  if (code.length < 12) return { ok: false, error: "Owner code too short" };
  const current = props.getProperty("OWNER_CODE");
  if (current && current !== code)
    return {
      ok: false,
      error: "This inbox already has an owner. Use your owner code.",
    };
  props.setProperty("OWNER_CODE", code);
  book(); // create the sheet now so it shows up in Drive
  sheet(FEEDBACK, FB_HEAD);
  sheet(STATS, ST_HEAD);
  return { ok: true, sheet: book().getUrl() };
}

function owner(r) {
  const code =
    PropertiesService.getScriptProperties().getProperty("OWNER_CODE");
  if (!code || clip(r.code, 100) !== code) throw new Error("Wrong owner code");
}

function list() {
  const items = rows(sheet(FEEDBACK, FB_HEAD)).map((row) => ({
    id: row[0],
    time: row[1] instanceof Date ? row[1].toISOString() : String(row[1]),
    name: row[3],
    rating: row[4],
    likes: row[5],
    dislikes: row[6],
    change: row[7],
    version: row[8],
    status: row[9] || "new",
  }));
  items.reverse();

  const st = rows(sheet(STATS, ST_HEAD)).map((row) => ({
    day:
      row[0] instanceof Date
        ? Utilities.formatDate(row[0], "UTC", "yyyy-MM-dd")
        : String(row[0]),
    user: row[1],
    meals: Number(row[2]) || 0,
    photo: Number(row[3]) || 0,
    text: Number(row[4]) || 0,
    manual: Number(row[5]) || 0,
    hasKey: !!row[7],
    hasPlan: !!row[8],
  }));
  return {
    ok: true,
    items: items,
    stats: st.slice(-5000),
    sheet: book().getUrl(),
  };
}

function mark(r) {
  const status = String(r.status || "");
  if (STATUSES.indexOf(status) < 0) return { ok: false, error: "Bad status" };
  const sh = sheet(FEEDBACK, FB_HEAD);
  const all = rows(sh);
  for (let i = 0; i < all.length; i++) {
    if (all[i][0] === r.id) {
      sh.getRange(i + 2, 10, 1, 2).setValues([[status, now()]]);
      return { ok: true };
    }
  }
  return { ok: false, error: "Not found" };
}

function out(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(
    ContentService.MimeType.JSON,
  );
}
