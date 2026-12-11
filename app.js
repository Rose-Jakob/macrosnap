import * as db from "./db.js";
import * as P from "./planner.js";
import { analyzeFood, getKey, setKey, testKey, lastModel } from "./gemini.js";
import * as FB from "./feedback.js";

// ---------------------------------------------------------------- state & storage

const load = (k, fallback) => {
  try {
    const v = JSON.parse(localStorage.getItem(k));
    return v ?? fallback;
  } catch {
    return fallback;
  }
};
const save = (k, v) => localStorage.setItem(k, JSON.stringify(v));

const S = {
  tab: "today",
  day: P.dayKey(),
  today: P.dayKey(),
  profile: load("ms.profile", {
    sex: "male",
    age: 25,
    height: 180,
    weight: 75,
    activity: "moderate",
  }),
  goal: load("ms.goal", { calories: 2500, protein: 150, carbs: 300, fat: 75 }),
  phases: load("ms.phases", []),
};
const saveProfile = () => save("ms.profile", S.profile);
const saveGoal = () => save("ms.goal", S.goal);
const savePhases = () => save("ms.phases", S.phases);

// ---------------------------------------------------------------- helpers

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = (s) =>
  String(s ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
const r0 = (n) => Math.round(Number(n) || 0);
const fmt = (n) => r0(n).toLocaleString("en-US");
const uid = () =>
  crypto.randomUUID
    ? crypto.randomUUID()
    : Date.now().toString(36) + Math.random().toString(36).slice(2);
const num = (v) => {
  const n = parseFloat(String(v).replace(",", "."));
  return Number.isFinite(n) ? n : 0;
};

function dayTitle(key) {
  if (key === S.today) return "Today";
  if (key === P.addDays(S.today, -1)) return "Yesterday";
  if (key === P.addDays(S.today, 1)) return "Tomorrow";
  return P.parseDay(key).toLocaleDateString("en-GB", { weekday: "long" });
}
const longDate = (key) =>
  P.parseDay(key).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
  });
const shortDate = (key) =>
  P.parseDay(key).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
  });

function toast(msg, action) {
  const t = $("#toast");
  t.innerHTML = esc(msg) + (action ? ` <button class="toast-btn">${esc(action.label)}</button>` : "");
  t.hidden = false;
  if (action)
    $(".toast-btn", t).onclick = () => {
      t.hidden = true;
      action.run();
    };
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (t.hidden = true), action ? 5000 : 2200);
}

/** Remove a meal, with a 5-second Undo. */
async function deleteMeal(entry) {
  await db.deleteEntry(entry.id);
  closeSheet();
  renderToday();
  toast("Meal deleted", {
    label: "Undo",
    run: async () => {
      await db.putEntry(entry);
      renderToday();
    },
  });
}

function ring(value, target, color, size, stroke, center = "") {
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const pct = target > 0 ? Math.min(value / target, 1) : 0;
  const over = target > 0 && value > target * 1.05;
  return `<div class="ring" style="width:${size}px;height:${size}px">
    <svg width="${size}" height="${size}">
      <circle cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke="var(--field)" stroke-width="${stroke}"/>
      <circle cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke="${over ? "var(--warn)" : color}" stroke-width="${stroke}"
        stroke-linecap="round" stroke-dasharray="${c}" stroke-dashoffset="${c * (1 - pct)}" style="transition:stroke-dashoffset .5s"/>
    </svg><div class="center">${center}</div></div>`;
}

function sumEntries(entries) {
  return entries.reduce(
    (t, e) => ({
      calories: t.calories + e.calories,
      protein: t.protein + e.protein,
      carbs: t.carbs + e.carbs,
      fat: t.fat + e.fat,
    }),
    { calories: 0, protein: 0, carbs: 0, fat: 0 },
  );
}

// ---------------------------------------------------------------- sheet (bottom modal)

function openSheet(title, html, onMount) {
  const sheet = $("#sheet");
  sheet.innerHTML = `<div class="grabber"></div>
    <div class="sheet-head"><h2>${esc(title)}</h2><button class="close" data-close aria-label="Close">✕</button></div>
    <div class="sheet-body">${html}</div>`;
  sheet.hidden = false;
  $("#sheet-backdrop").hidden = false;
  sheet.scrollTop = 0;
  $("[data-close]", sheet).onclick = closeSheet;
  document.body.style.overflow = "hidden";
  onMount?.(sheet);
}
function closeSheet() {
  $("#sheet").hidden = true;
  $("#sheet-backdrop").hidden = true;
  $("#sheet").innerHTML = "";
  document.body.style.overflow = "";
}
$("#sheet-backdrop").onclick = closeSheet;

// ---------------------------------------------------------------- tabs

function setTab(tab) {
  S.tab = tab;
  $$(".tab").forEach((b) =>
    b.classList.toggle("active", b.dataset.tab === tab),
  );
  $("#snap").hidden = tab !== "today";
  $("#add-manual").hidden = tab !== "today";
  render();
  window.scrollTo(0, 0);
}
$$(".tab").forEach((b) => (b.onclick = () => setTab(b.dataset.tab)));

function render() {
  if (S.tab === "today") return renderToday();
  if (S.tab === "plan") return renderPlan();
  if (S.tab === "feedback") return renderFeedback();
  return renderSettings();
}

// ---------------------------------------------------------------- TODAY

const isDone = (e) => !e.status;

async function renderToday() {
  const entries = await db.entriesForDay(S.day);
  if (S.tab !== "today") return;
  const { targets: t, phase } = P.targetsOn(S.day, S.phases, S.profile, S.goal);
  const sum = sumEntries(entries.filter(isDone));
  const left = t.calories - sum.calories;
  const next = P.nextPhase(S.day, S.phases);

  const macro = (label, key, color) => {
    const eaten = sum[key];
    const target = t[key];
    const rest = target - eaten;
    const pct = target > 0 ? Math.min((eaten / target) * 100, 100) : 0;
    return `<div class="macro">
      <div class="val ${rest < -5 ? "over" : ""}">${fmt(Math.abs(rest))}g</div>
      <div class="lbl">${label} ${rest >= 0 ? "left" : "over"}</div>
      <div class="bar"><i style="width:${pct}%;background:${color}"></i></div>
      <div class="eaten">${fmt(eaten)} / ${fmt(target)}g</div></div>`;
  };

  let phaseHtml = "";
  if (phase) {
    const info = P.PHASES[phase.kind];
    const daysLeft = P.daysBetween(S.day, phase.end);
    phaseHtml = `<button class="phase-chip" data-goto-plan style="width:100%;text-align:left">
      <span class="dot" style="background:${info.color}"></span>
      <span style="flex:1"><b>${info.label}</b> · ${daysLeft === 0 ? "last day" : daysLeft + " days left"}${
        next
          ? `<br><span class="muted small">Then ${P.PHASES[next.kind].label.toLowerCase()} from ${shortDate(next.start)}</span>`
          : ""
      }</span><span class="muted">›</span></button>`;
  } else if (next) {
    phaseHtml = `<button class="phase-chip" data-goto-plan style="width:100%;text-align:left">
      <span class="dot" style="background:${P.PHASES[next.kind].color}"></span>
      <span style="flex:1">${P.PHASES[next.kind].label} starts ${shortDate(next.start)} · <span class="muted">daily goal until then</span></span><span class="muted">›</span></button>`;
  }

  const thumb = (e) =>
    e.thumb
      ? `<img class="thumb" src="${e.thumb}" alt="">`
      : `<div class="thumb">${e.text ? "✍️" : "🍽️"}</div>`;
  const time = (e) =>
    `<span class="time">${new Date(e.time).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}</span>`;
  const row = (e) => {
    if (e.status === "pending")
      return `<button class="meal pending" data-entry="${esc(e.id)}">${thumb(e)}
        <div class="info"><div class="name">Analyzing…</div>
          <div class="skel"><i></i><i></i></div>
          <div class="muted small">You can close the app, it keeps going</div></div>
        <div class="mini-spin"></div></button>`;
    if (e.status === "error")
      return `<button class="meal failed" data-entry="${esc(e.id)}">${thumb(e)}
        <div class="info"><div class="name">Couldn't analyze</div>
          <div class="muted small">${esc(e.error || "")}</div>
          <div class="small" style="font-weight:650;margin-top:4px">Tap to retry or enter manually</div></div>${time(e)}</button>`;
    return `<button class="meal" data-entry="${esc(e.id)}">${thumb(e)}
        <div class="info">
          <div class="name">${esc(e.name)}</div>
          <div class="kc">🔥 ${fmt(e.calories)} kcal</div>
          <div class="chips"><span><b class="c-p">P</b> ${fmt(e.protein)}g</span><span><b class="c-c">C</b> ${fmt(e.carbs)}g</span><span><b class="c-f">F</b> ${fmt(e.fat)}g</span></div>
        </div>${time(e)}</button>`;
  };

  const meals = entries.length
    ? entries.map((e) => `<div class="swipe" data-swipe="${esc(e.id)}"><button class="del-btn" data-delete="${esc(e.id)}">🗑<span>Delete</span></button>${row(e)}</div>`).join("")
    : `<div class="empty"><div class="big">📸</div>No food logged ${S.day === S.today ? "yet today" : "on this day"}.<br>Tap the camera button to snap your meal.</div>`;

  $("#view").innerHTML = `
    <div class="top">
      <div><h1>${dayTitle(S.day)}</h1><div class="sub">${longDate(S.day)}</div></div>
      <div class="daynav">
        <button class="round" data-prev aria-label="Previous day">‹</button>
        ${S.day !== S.today ? `<button class="pill-btn" data-today>Today</button>` : ""}
        <button class="round" data-next aria-label="Next day" ${S.day >= S.today ? "disabled" : ""}>›</button>
      </div>
    </div>
    ${getKey() ? "" : `<div class="banner">To analyze photos, add your free Gemini key. <button data-goto-settings>Open Settings</button></div>`}
    <div class="card kcal-card">
      <div>
        <div class="kcal-big ${left < 0 ? "over" : ""}">${fmt(Math.abs(left))}</div>
        <div class="kcal-label">${left >= 0 ? "Calories left" : "Calories over"}</div>
        <div class="kcal-meta">${fmt(sum.calories)} eaten · goal ${fmt(t.calories)}</div>
      </div>
      ${ring(sum.calories, t.calories, "var(--kcal)", 118, 12, "🔥")}
    </div>
    <div class="macros">
      ${macro("Protein", "protein", "var(--protein)")}
      ${macro("Carbs", "carbs", "var(--carbs)")}
      ${macro("Fat", "fat", "var(--fat)")}
    </div>
    ${phaseHtml}
    <div class="section-title">Meals</div>
    ${meals}`;

  $("[data-prev]").onclick = () => ((S.day = P.addDays(S.day, -1)), render());
  $("[data-next]").onclick = () => ((S.day = P.addDays(S.day, 1)), render());
  $("[data-today]")?.addEventListener(
    "click",
    () => ((S.day = S.today), render()),
  );
  $("[data-goto-settings]")?.addEventListener("click", () =>
    setTab("settings"),
  );
  $$("[data-goto-plan]").forEach((b) => (b.onclick = () => setTab("plan")));
  $$("[data-entry]").forEach(
    (b) =>
      (b.onclick = () => {
        if (b.dataset.swiped) return; // a tap on an opened row only closes it
        const e = entries.find((x) => x.id === b.dataset.entry);
        if (e.status === "pending") {
          if (!inFlight.has(e.id)) processEntry(e.id);
          return toast("Still analyzing…");
        }
        if (e.status === "error") return openFailed(e);
        if (e.items?.length) return openMealEditor(e);
        openEntryEditor(e);
      }),
  );
  $$("[data-delete]").forEach((b) => (b.onclick = () => deleteMeal(entries.find((x) => x.id === b.dataset.delete))));
  $$("[data-swipe]").forEach(enableSwipe);
  document.body.classList.remove("row-open");
}

// Swipe a meal to the left to show its Delete button (one open row at a time).
const SWIPE_W = 92;
function setOpen(row, open) {
  row.style.transform = open ? `translateX(-${SWIPE_W}px)` : "";
  row.dataset.open = open ? "1" : "";
  const wrap = row.parentElement;
  if (open) wrap.classList.add("armed");
  else setTimeout(() => !row.dataset.open && wrap.classList.remove("armed"), 260);
  document.body.classList.toggle("row-open", !!$("[data-swipe] .meal[data-open='1']"));
}
function closeSwipes(except) {
  $$("[data-swipe] .meal").forEach((m) => m !== except && setOpen(m, false));
}
function swallowClick(row) {
  row.dataset.swiped = "1";
  setTimeout(() => (row.dataset.swiped = ""), 350);
}
function enableSwipe(wrap) {
  const row = $(".meal", wrap);
  let x0 = 0, y0 = 0, base = 0, dx = 0, dragging = false, decided = false;
  row.addEventListener(
    "touchstart",
    (ev) => {
      const t = ev.touches[0];
      x0 = t.clientX;
      y0 = t.clientY;
      base = row.dataset.open ? -SWIPE_W : 0;
      dx = 0;
      dragging = false;
      decided = false;
    },
    { passive: true },
  );
  row.addEventListener(
    "touchmove",
    (ev) => {
      const t = ev.touches[0];
      const mx = t.clientX - x0;
      const my = t.clientY - y0;
      if (!decided && (Math.abs(mx) > 8 || Math.abs(my) > 8)) {
        decided = true;
        dragging = Math.abs(mx) > Math.abs(my); // sideways = swipe, up/down = normal scrolling
        if (dragging) {
          closeSwipes(row);
          wrap.classList.add("armed");
        }
      }
      if (!dragging) return;
      ev.preventDefault();
      dx = mx;
      row.style.transition = "none";
      row.style.transform = `translateX(${Math.max(-SWIPE_W - 30, Math.min(0, base + dx))}px)`;
    },
    { passive: false },
  );
  row.addEventListener("touchend", () => {
    row.style.transition = "";
    if (dragging) {
      swallowClick(row);
      setOpen(row, base + dx < -SWIPE_W / 2);
    } else if (row.dataset.open) {
      swallowClick(row);
      setOpen(row, false);
    }
  });
}

// A new day starts automatically: if you were looking at "today", jump to the new today.
function checkDayRollover() {
  const now = P.dayKey();
  if (now !== S.today) {
    const wasToday = S.day === S.today;
    S.today = now;
    if (wasToday) S.day = now;
    render();
  }
}
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible") return;
  checkDayRollover();
  resumePending();
});
window.addEventListener("online", resumePending);
setInterval(checkDayRollover, 60000);

/** Timestamp for a new entry on the selected day: now for today, noon for other days. */
function timeForDay() {
  if (S.day === S.today) return Date.now();
  return P.parseDay(S.day).getTime();
}

// ---------------------------------------------------------------- add food

$("#snap").onclick = () =>
  openSheet(
    "Add food",
    `
    <button class="action" data-a="cam"><span class="ai">📷</span><span>Take a photo<small>Snap your meal, AI counts it</small></span></button>
    <button class="action" data-a="lib"><span class="ai">🖼️</span><span>Choose from photos<small>Use a picture you already took</small></span></button>
    <button class="action" data-a="text"><span class="ai">✍️</span><span>Describe it<small>"2 eggs, toast with butter, coffee with milk"</small></span></button>
    <button class="action" data-a="manual"><span class="ai">➕</span><span>Enter manually<small>Type the calories and macros yourself</small></span></button>
    ${S.day !== S.today ? `<p class="muted small" style="text-align:center">Adding to ${esc(dayTitle(S.day))}, ${esc(longDate(S.day))}</p>` : ""}`,
    (sheet) => {
      $('[data-a="cam"]', sheet).onclick = () => $("#cam-input").click();
      $('[data-a="lib"]', sheet).onclick = () => $("#lib-input").click();
      $('[data-a="text"]', sheet).onclick = openDescribe;
      $('[data-a="manual"]', sheet).onclick = () => openEntryEditor(null);
    },
  );

for (const id of ["#cam-input", "#lib-input"]) {
  $(id).addEventListener("change", async (ev) => {
    const file = ev.target.files?.[0];
    ev.target.value = "";
    if (!file) return;
    closeSheet();
    try {
      const img = await prepareImage(file);
      startAnalysis({ upload: img.imageBase64, thumb: img.thumb });
    } catch (e) {
      toast("Could not read that photo");
      console.error(e);
    }
  });
}

function loadImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => resolve({ img, url });
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("image decode failed"));
    };
    img.src = url;
  });
}

function drawScaled(img, maxSide, quality) {
  const scale = Math.min(
    1,
    maxSide / Math.max(img.naturalWidth, img.naturalHeight),
  );
  const w = Math.round(img.naturalWidth * scale);
  const h = Math.round(img.naturalHeight * scale);
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  canvas.getContext("2d").drawImage(img, 0, 0, w, h);
  return canvas.toDataURL("image/jpeg", quality);
}

async function prepareImage(file) {
  const { img, url } = await loadImage(file);
  const upload = drawScaled(img, 896, 0.8); // sent to Gemini: small = fast upload, still sharp enough
  const thumb = drawScaled(img, 480, 0.72); // kept on the phone
  URL.revokeObjectURL(url);
  return { imageBase64: upload.split(",")[1], thumb };
}

function openDescribe() {
  openSheet(
    "Describe your food",
    `<label class="field"><span>What did you eat? Add amounts if you know them.</span>
      <textarea id="desc" placeholder="e.g. Bowl of oats (60 g) with a banana, 250 ml semi-skimmed milk and a spoon of peanut butter"></textarea></label>
     <button class="btn" id="go">Analyze</button>`,
    (sheet) => {
      const ta = $("#desc", sheet);
      setTimeout(() => ta.focus(), 250);
      $("#go", sheet).onclick = () => {
        const text = ta.value.trim();
        if (!text) return ta.focus();
        closeSheet();
        startAnalysis({ text });
      };
    },
  );
}

// ---------------------------------------------------------------- background analysis
//
// Like Cal AI: the photo goes straight into the day's list as "Analyzing…" and is filled in when Gemini answers.
// The pending entry (with its photo) is stored on the phone, so if iOS cuts the connection because the app was
// closed, the analysis simply starts again the next time the app is opened.

const inFlight = new Set();

async function startAnalysis({ upload = "", thumb = "", text = "" }) {
  const e = {
    id: uid(),
    day: S.day,
    time: timeForDay(),
    name: text ? text.slice(0, 60) : "Meal",
    status: "pending",
    upload,
    thumb,
    text,
    note: "",
    attempts: 0,
    items: [],
    mult: 1,
    calories: 0,
    protein: 0,
    carbs: 0,
    fat: 0,
    confidence: "",
    notes: "",
    details: "",
  };
  await db.putEntry(e);
  if (S.tab !== "today") setTab("today");
  else renderToday();
  window.scrollTo({ top: document.body.scrollHeight, behavior: "smooth" });
  processEntry(e.id);
}

function applyResult(e, r) {
  e.items = r.items;
  e.name = r.mealName;
  e.confidence = r.confidence;
  e.notes = r.notes;
  recalc(e);
}

function recalc(e) {
  const m = e.mult || 1;
  const t = e.items.reduce(
    (a, it) => ({
      calories: a.calories + it.calories,
      protein: a.protein + it.protein,
      carbs: a.carbs + it.carbs,
      fat: a.fat + it.fat,
    }),
    { calories: 0, protein: 0, carbs: 0, fat: 0 },
  );
  e.calories = r0(t.calories * m);
  e.protein = r0(t.protein * m);
  e.carbs = r0(t.carbs * m);
  e.fat = r0(t.fat * m);
  e.details = e.items
    .map(
      (it) =>
        `${it.name}${it.portion ? ` (${it.portion})` : ""} · ${r0(it.calories * m)} kcal`,
    )
    .join("\n");
}

async function processEntry(id) {
  if (inFlight.has(id)) return;
  inFlight.add(id);
  try {
    const e = await db.getEntry(id);
    if (!e || e.status !== "pending") return;
    let r;
    try {
      r = await analyzeFood({
        imageBase64: e.upload || undefined,
        text: e.text || undefined,
        note: e.note || undefined,
      });
    } catch (err) {
      const cur = await db.getEntry(id);
      if (!cur) return;
      cur.attempts = (cur.attempts || 0) + 1;
      if (err.network && cur.attempts < 6) {
        // Connection dropped (usually: app was closed). Stay "pending"; retried when the app is visible/online again.
        await db.putEntry(cur);
        if (
          document.visibilityState === "visible" &&
          navigator.onLine !== false
        )
          setTimeout(() => resumePending(), 2500);
        return;
      }
      cur.status = "error";
      cur.error = err.network ? "No connection to Google." : err.message;
      await db.putEntry(cur);
      return;
    }
    const cur = await db.getEntry(id); // re-read: may have been deleted or edited meanwhile
    if (!cur) return;
    if (!r.isFood) {
      cur.status = "error";
      cur.error = "No food found. " + (r.notes || "");
    } else {
      applyResult(cur, r);
      delete cur.status;
      delete cur.error;
      cur.attempts = 0;
      if (document.visibilityState === "visible")
        toast(`✓ ${cur.name} · ${fmt(cur.calories)} kcal`);
    }
    await db.putEntry(cur);
  } finally {
    inFlight.delete(id);
    if (S.tab === "today") renderToday();
  }
}

async function resumePending() {
  if (!getKey()) return;
  const all = await db.allEntries();
  for (const e of all)
    if (e.status === "pending" && !inFlight.has(e.id)) processEntry(e.id);
}

function openFailed(e) {
  openSheet(
    "Couldn't analyze",
    `${e.thumb ? `<img class="photo" src="${e.thumb}" alt="">` : e.text ? `<div class="card">${esc(e.text)}</div>` : ""}
    <div class="card"><p class="muted" style="margin:0">${esc(e.error || "Something went wrong.")}</p></div>
    <button class="btn" id="retry">Try again</button>
    <button class="btn secondary" id="manual">Enter it manually</button>
    <button class="btn danger" id="del">Delete</button>`,
    (sheet) => {
      $("#retry", sheet).onclick = async () => {
        Object.assign(e, { status: "pending", error: "", attempts: 0 });
        await db.putEntry(e);
        closeSheet();
        renderToday();
        processEntry(e.id);
      };
      $("#manual", sheet).onclick = () =>
        openEntryEditor(
          {
            ...e,
            status: undefined,
            error: undefined,
            name: e.text ? e.text.slice(0, 60) : "",
          },
          { asNew: true },
        );
      $("#del", sheet).onclick = () => deleteMeal(e);
    },
  );
}

// ---------------------------------------------------------------- meal editor (analyzed meals)

function openMealEditor(entry) {
  const e = {
    ...entry,
    items: entry.items.map((it) => ({ ...it })),
    mult: entry.mult || 1,
  };
  let note = "";
  openSheet("Your meal", `<div id="an"></div>`, draw);

  function draw(sheet) {
    const box = $("#an", sheet);
    recalc(e);
    const itemHtml = e.items
      .map(
        (it, i) => `<div class="item" data-i="${i}">
        <div class="spread" style="margin-bottom:8px">
          <input type="text" data-f="name" value="${esc(it.name)}" aria-label="Food name">
          <button class="x" data-del aria-label="Remove">✕</button>
        </div>
        ${it.portion ? `<div class="muted small" style="margin:0 2px 8px">${esc(it.portion)}</div>` : ""}
        <div class="grid4">
          <label class="field"><span>kcal</span><input type="number" inputmode="decimal" data-f="calories" value="${r0(it.calories)}"></label>
          <label class="field"><span class="c-p">Protein</span><input type="number" inputmode="decimal" data-f="protein" value="${r0(it.protein)}"></label>
          <label class="field"><span class="c-c">Carbs</span><input type="number" inputmode="decimal" data-f="carbs" value="${r0(it.carbs)}"></label>
          <label class="field"><span class="c-f">Fat</span><input type="number" inputmode="decimal" data-f="fat" value="${r0(it.fat)}"></label>
        </div></div>`,
      )
      .join("");

    box.innerHTML = `${e.thumb ? `<img class="photo" src="${e.thumb}" alt="">` : ""}
      <label class="field"><span>Meal name</span><input type="text" id="mealname" value="${esc(e.name)}"></label>
      <div class="card" id="tot"></div>
      <h3 class="muted small" style="margin:4px 4px 8px">HOW MUCH DID YOU EAT?</h3>
      <div class="mult">${[0.5, 0.75, 1, 1.5, 2]
        .map(
          (m) =>
            `<button data-m="${m}" class="${m === e.mult ? "on" : ""}">${m === 0.5 ? "½" : m === 0.75 ? "¾" : m === 1.5 ? "1½" : m}×</button>`,
        )
        .join("")}</div>
      <div class="spread" style="margin:18px 4px 10px"><b>What's in it</b>${e.confidence ? `<span class="conf ${e.confidence}">${e.confidence} confidence</span>` : ""}</div>
      ${itemHtml}
      <button class="btn secondary" id="additem">+ Add an item</button>
      ${e.notes ? `<p class="muted small" style="margin:14px 4px">💡 ${esc(e.notes)}</p>` : ""}
      <label class="field" style="margin-top:14px"><span>Something wrong? Tell the AI and re-analyze</span>
        <input type="text" id="note" placeholder="e.g. it was 200 g chicken, no sauce" value="${esc(note)}"></label>
      <button class="btn secondary" id="fix">Re-analyze with this note</button>
      <label class="field" style="margin-top:14px"><span>Day</span><input type="date" id="e-day" value="${e.day}" max="${S.today}"></label>
      <button class="btn danger" id="delmeal">Delete meal</button>
      <div class="sticky-save"><button class="btn" id="save">Save</button></div>`;

    const updateTotals = () => {
      recalc(e);
      $("#tot", box).innerHTML =
        `<div class="spread"><div><div class="kcal-big" style="font-size:34px">${fmt(e.calories)}</div><div class="kcal-label">kcal${e.mult !== 1 ? ` · ${e.mult}× portion` : ""}</div></div>
        <div class="chips" style="font-size:15px;flex-direction:column;gap:2px;text-align:right">
          <span><b class="c-p">Protein</b> ${fmt(e.protein)}g</span><span><b class="c-c">Carbs</b> ${fmt(e.carbs)}g</span><span><b class="c-f">Fat</b> ${fmt(e.fat)}g</span></div></div>`;
    };
    updateTotals();

    $$(".item", box).forEach((el) => {
      const it = e.items[Number(el.dataset.i)];
      $$("[data-f]", el).forEach((inp) =>
        inp.addEventListener("input", () => {
          it[inp.dataset.f] =
            inp.dataset.f === "name" ? inp.value : num(inp.value);
          updateTotals();
        }),
      );
      $("[data-del]", el).onclick = () => {
        e.items.splice(Number(el.dataset.i), 1);
        draw(sheet);
      };
    });
    $("#mealname", box).oninput = (ev) => (e.name = ev.target.value);
    $("#additem", box).onclick = () => {
      e.items.push({
        name: "Extra item",
        portion: "",
        grams: 0,
        calories: 0,
        protein: 0,
        carbs: 0,
        fat: 0,
      });
      draw(sheet);
    };
    $$("[data-m]", box).forEach(
      (b) => (b.onclick = () => ((e.mult = Number(b.dataset.m)), draw(sheet))),
    );
    $("#note", box).oninput = (ev) => (note = ev.target.value);
    $("#e-day", box).onchange = (ev) => {
      if (ev.target.value && ev.target.value !== e.day) {
        e.day = ev.target.value;
        e.time = P.parseDay(e.day).getTime();
      }
    };
    $("#fix", box).onclick = async () => {
      if (!note.trim()) return $("#note", box).focus();
      Object.assign(e, {
        status: "pending",
        note: [entry.note, note.trim()].filter(Boolean).join(". "),
        attempts: 0,
      });
      await db.putEntry(e);
      closeSheet();
      renderToday();
      processEntry(e.id);
    };
    $("#delmeal", box).onclick = async () => {
      deleteMeal(entry);
    };
    $("#save", box).onclick = async () => {
      e.name = e.name.trim() || "Meal";
      recalc(e);
      await db.putEntry(e);
      closeSheet();
      toast("Saved ✓");
      renderToday();
    };
  }
}

// ---------------------------------------------------------------- edit / manual entry

function openEntryEditor(entry, { asNew = false } = {}) {
  const isNew = !entry || asNew;
  const e = entry || {
    id: uid(),
    day: S.day,
    time: timeForDay(),
    name: "",
    details: "",
    calories: 0,
    protein: 0,
    carbs: 0,
    fat: 0,
    confidence: "",
    thumb: "",
  };
  const blank = !entry || asNew;
  openSheet(
    isNew ? "Add manually" : "Edit meal",
    `${e.thumb ? `<img class="photo" src="${e.thumb}" alt="">` : ""}
    <label class="field"><span>Name</span><input type="text" id="e-name" value="${esc(e.name)}" placeholder="e.g. Protein shake"></label>
    <div class="grid2">
      <label class="field"><span>Calories (kcal)</span><input type="number" inputmode="decimal" id="e-cal" value="${blank ? "" : r0(e.calories)}"></label>
      <label class="field"><span class="c-p">Protein (g)</span><input type="number" inputmode="decimal" id="e-p" value="${blank ? "" : r0(e.protein)}"></label>
      <label class="field"><span class="c-c">Carbs (g)</span><input type="number" inputmode="decimal" id="e-c" value="${blank ? "" : r0(e.carbs)}"></label>
      <label class="field"><span class="c-f">Fat (g)</span><input type="number" inputmode="decimal" id="e-f" value="${blank ? "" : r0(e.fat)}"></label>
    </div>
    <p class="muted small" id="e-hint" style="margin:-4px 4px 12px"></p>
    <label class="field"><span>Day</span><input type="date" id="e-day" value="${e.day}" max="${S.today}"></label>
    <button class="btn" id="e-save">Save</button>
    ${entry && !asNew ? `<button class="btn danger" id="e-del">Delete meal</button>` : ""}`,
    (sheet) => {
      const hint = () => {
        const p = num($("#e-p", sheet).value);
        const c = num($("#e-c", sheet).value);
        const f = num($("#e-f", sheet).value);
        const calc = p * 4 + c * 4 + f * 9;
        $("#e-hint", sheet).textContent =
          calc > 0
            ? `Macros add up to ≈ ${fmt(calc)} kcal${!num($("#e-cal", sheet).value) ? " (used if you leave calories empty)" : ""}`
            : "";
      };
      $$("input[type=number]", sheet).forEach((i) =>
        i.addEventListener("input", hint),
      );
      hint();
      if (blank) setTimeout(() => $("#e-name", sheet).focus(), 250);
      $("#e-save", sheet).onclick = async () => {
        const p = num($("#e-p", sheet).value);
        const c = num($("#e-c", sheet).value);
        const f = num($("#e-f", sheet).value);
        let cal = num($("#e-cal", sheet).value);
        if (!cal) cal = p * 4 + c * 4 + f * 9;
        const newDay = $("#e-day", sheet).value || e.day;
        const updated = {
          ...e,
          name: $("#e-name", sheet).value.trim() || "Food",
          calories: r0(cal),
          protein: r0(p),
          carbs: r0(c),
          fat: r0(f),
          items: [],
        };
        delete updated.status;
        delete updated.error;
        if (newDay !== e.day) {
          updated.day = newDay;
          updated.time = P.parseDay(newDay).getTime();
        }
        await db.putEntry(updated);
        closeSheet();
        toast("Saved ✓");
        renderToday();
      };
      $("#e-del", sheet)?.addEventListener("click", async () => {
        deleteMeal(entry);
      });
    },
  );
}

// ---------------------------------------------------------------- manual add (+ button)
// Type it yourself: from the label (per 100 g × grams) or the totals. Products are remembered,
// so next time it's: tap "Chicken Delhaize", type the grams, save.

const loadFoods = () => load("ms.foods", []);
const saveFoods = (f) => save("ms.foods", f.slice(0, 40));

function openManual() {
  let mode = load("ms.manual.mode", "per100"); // "per100" | "total"
  let picked = null;

  function draw(sheet) {
    const foods = loadFoods();
    $(".sheet-body", sheet).innerHTML = `
      ${
        foods.length
          ? `<div class="section-title" style="margin-top:0">My products</div>
        <div class="food-chips">${foods
          .map(
            (f, i) =>
              `<span class="food-chip ${picked === i ? "on" : ""}"><button data-food="${i}">${esc(f.name)}</button><button data-forget="${i}" aria-label="Forget ${esc(f.name)}">×</button></span>`,
          )
          .join("")}</div>`
          : ""
      }
      <label class="field"><span>What is it?</span><input type="text" id="m-name" placeholder="e.g. Chicken breast Delhaize" autocomplete="off"></label>
      <div class="seg" id="m-mode">
        <button data-m="per100" class="${mode === "per100" ? "on" : ""}">Per 100 g (label)</button>
        <button data-m="total" class="${mode === "total" ? "on" : ""}">Total</button>
      </div>
      ${
        mode === "per100"
          ? `<label class="field"><span>How much did you eat? (g)</span><input type="number" inputmode="decimal" id="m-grams" placeholder="e.g. 599"></label>
             <p class="muted small" style="margin:-4px 4px 8px">Per 100 g, as on the package:</p>`
          : ""
      }
      <div class="grid4">
        <label class="field"><span>kcal</span><input type="number" inputmode="decimal" id="m-cal"></label>
        <label class="field"><span class="c-p">Protein</span><input type="number" inputmode="decimal" id="m-p"></label>
        <label class="field"><span class="c-c">Carbs</span><input type="number" inputmode="decimal" id="m-c"></label>
        <label class="field"><span class="c-f">Fat</span><input type="number" inputmode="decimal" id="m-f"></label>
      </div>
      <div class="m-total" id="m-total"></div>
      ${mode === "per100" ? `<label class="switch"><span>Remember this product</span><input type="checkbox" id="m-keep" checked></label>` : ""}
      <button class="btn" id="m-save">Add to ${esc(dayTitle(S.day).toLowerCase() === "today" ? "today" : dayTitle(S.day))}</button>`;

    const v = (id) => num($(id, sheet).value);
    const totals = () => {
      let cal = v("#m-cal"),
        p = v("#m-p"),
        c = v("#m-c"),
        f = v("#m-f");
      if (!cal) cal = p * 4 + c * 4 + f * 9;
      const k = mode === "per100" ? v("#m-grams") / 100 : 1;
      return { calories: cal * k, protein: p * k, carbs: c * k, fat: f * k };
    };
    const update = () => {
      const t = totals();
      const g = mode === "per100" ? v("#m-grams") : 0;
      $("#m-total", sheet).innerHTML =
        t.calories > 0 && (mode === "total" || g > 0)
          ? `<b>${fmt(t.calories)} kcal</b>${g ? ` for ${fmt(g)} g` : ""} · <b class="c-p">P</b> ${fmt(t.protein)}g · <b class="c-c">C</b> ${fmt(t.carbs)}g · <b class="c-f">F</b> ${fmt(t.fat)}g`
          : `<span class="muted">${mode === "per100" ? "Fill in the grams and the label values" : "Fill in at least the kcal or the macros"}</span>`;
    };
    $$("input", sheet).forEach((i) => i.addEventListener("input", update));

    if (picked != null && foods[picked]) {
      const f = foods[picked];
      $("#m-name", sheet).value = f.name;
      $("#m-cal", sheet).value = f.per.calories || "";
      $("#m-p", sheet).value = f.per.protein || "";
      $("#m-c", sheet).value = f.per.carbs || "";
      $("#m-f", sheet).value = f.per.fat || "";
      setTimeout(() => $("#m-grams", sheet)?.focus(), 150);
    } else setTimeout(() => $("#m-name", sheet).focus(), 250);
    update();

    $("[data-close]", sheet).onclick = closeSheet;
    $$("[data-m]", sheet).forEach(
      (b) =>
        (b.onclick = () => {
          mode = b.dataset.m;
          save("ms.manual.mode", mode);
          draw(sheet);
        }),
    );
    $$("[data-food]", sheet).forEach(
      (b) =>
        (b.onclick = () => {
          picked = Number(b.dataset.food);
          if (mode !== "per100")
            ((mode = "per100"), save("ms.manual.mode", mode));
          draw(sheet);
        }),
    );
    $$("[data-forget]", sheet).forEach(
      (b) =>
        (b.onclick = () => {
          const all = loadFoods();
          const gone = all.splice(Number(b.dataset.forget), 1)[0];
          saveFoods(all);
          picked = null;
          draw(sheet);
          toast(`Forgot ${gone.name}`);
        }),
    );

    $("#m-save", sheet).onclick = async () => {
      const name = $("#m-name", sheet).value.trim();
      const grams = mode === "per100" ? v("#m-grams") : 0;
      const t = totals();
      if (mode === "per100" && !grams) return toast("Fill in how many grams");
      if (!(t.calories > 0)) return toast("Fill in the kcal or the macros");

      if (mode === "per100" && $("#m-keep", sheet)?.checked && name) {
        const per = {
          calories:
            v("#m-cal") || v("#m-p") * 4 + v("#m-c") * 4 + v("#m-f") * 9,
          protein: v("#m-p"),
          carbs: v("#m-c"),
          fat: v("#m-f"),
        };
        const rest = loadFoods().filter(
          (f) => f.name.toLowerCase() !== name.toLowerCase(),
        );
        saveFoods([{ name, per }, ...rest]);
      }

      await db.putEntry({
        id: uid(),
        day: S.day,
        time: timeForDay(),
        name: (name || "Food") + (grams ? ` · ${fmt(grams)} g` : ""),
        details: "",
        items: [],
        calories: r0(t.calories),
        protein: r0(t.protein),
        carbs: r0(t.carbs),
        fat: r0(t.fat),
        confidence: "",
        thumb: "",
      });
      closeSheet();
      toast(`✓ ${name || "Food"} · ${fmt(t.calories)} kcal`);
      renderToday();
    };
  }
  openSheet("Add manually", "", draw);
}
$("#add-manual").onclick = openManual;
// ---------------------------------------------------------------- PLAN

function targetsBox(t) {
  return `<div class="targets">
    <div><b>${fmt(t.calories)}</b><span>kcal</span></div>
    <div><b class="c-p">${fmt(t.protein)}g</b><span>protein</span></div>
    <div><b class="c-c">${fmt(t.carbs)}g</b><span>carbs</span></div>
    <div><b class="c-f">${fmt(t.fat)}g</b><span>fat</span></div></div>`;
}

function weeklyText(calories) {
  const w = P.weeklyChangeKg(calories, S.profile);
  if (Math.abs(w) < 0.05) return "Expected: weight stays about the same";
  return `Expected: about ${w > 0 ? "+" : "−"}${Math.abs(w).toFixed(2)} kg per week`;
}

function timelineHtml() {
  if (!S.phases.length) return "";
  const sorted = [...S.phases].sort((a, b) => (a.start < b.start ? -1 : 1));
  const from = sorted[0].start;
  const to = sorted.reduce((m, p) => (p.end > m ? p.end : m), sorted[0].end);
  const total = Math.max(1, P.daysBetween(from, to) + 1);
  let cursor = from;
  let segs = "";
  for (const p of sorted) {
    if (p.start > cursor) {
      segs += `<div class="seg-p" style="flex:${P.daysBetween(cursor, p.start)};background:transparent"></div>`;
    }
    const start = p.start > cursor ? p.start : cursor;
    if (p.end >= start) {
      const len = P.daysBetween(start, p.end) + 1;
      segs += `<div class="seg-p" style="flex:${len};background:${P.PHASES[p.kind].color}">${P.PHASES[p.kind].short}</div>`;
      cursor = P.addDays(p.end, 1);
    }
  }
  const nowPct = ((P.daysBetween(from, S.today) + 0.5) / total) * 100;
  const now =
    nowPct >= 0 && nowPct <= 100
      ? `<div class="now" style="left:${nowPct}%"></div>`
      : "";
  return `<div class="timeline">${segs}${now}</div><div class="tl-labels"><span>${shortDate(from)}</span><span>${shortDate(to)}</span></div>`;
}

function renderPlan() {
  const pr = S.profile;
  const tdee = P.maintenance(pr);
  const { targets: t, phase } = P.targetsOn(S.today, S.phases, pr, S.goal);
  const sorted = [...S.phases].sort((a, b) => (a.start < b.start ? -1 : 1));
  const bulkEnd = P.addDays(P.nextMonthDay(3, 1), -1);
  const cutEnd = P.nextMonthDay(6, 21, bulkEnd);

  const current = phase
    ? `<div class="spread"><h2 style="margin:0">${P.PHASES[phase.kind].emoji} ${P.PHASES[phase.kind].label}</h2><span class="muted small">until ${shortDate(phase.end)}</span></div>
       ${targetsBox(t)}
       <p class="muted small" style="margin:10px 2px 0">${phase.custom ? "Your own numbers" : P.PHASES[phase.kind].summary}. ${weeklyText(t.calories)}.</p>`
    : `<h2>No phase active today</h2>${targetsBox(t)}<p class="muted small" style="margin:10px 2px 0">Using your fixed daily goal below. Add a phase to let the app calculate your numbers.</p>`;

  const rows = sorted
    .map((p) => {
      const pt = P.targetsForPhase(p, pr);
      const isNow = phase && p.id === phase.id;
      const past = p.end < S.today;
      return `<button class="phase-row" data-phase="${p.id}" style="${past ? "opacity:.5" : ""}">
        <span class="em">${P.PHASES[p.kind].emoji}</span>
        <span class="grow"><b>${P.PHASES[p.kind].label}</b>${isNow ? `<span class="tag now">NOW</span>` : ""}${p.custom ? `<span class="tag">custom</span>` : ""}<br>
        <span class="muted small">${shortDate(p.start)} → ${shortDate(p.end)} · ${fmt(pt.calories)} kcal · ${fmt(pt.protein)}g protein</span></span>
        <span class="muted">›</span></button>`;
    })
    .join("");

  $("#view").innerHTML = `
    <div class="top"><div><h1>Plan</h1><div class="sub">Your goals and phases</div></div></div>

    <div class="card">${current}</div>

    <div class="card">
      <h2>Your phases</h2>
      ${timelineHtml()}
      ${rows || `<p class="muted small">No phases yet. A phase is a period with one goal, e.g. "lean bulk until March", then "cut until summer". The app switches automatically on the start date.</p>`}
      <button class="btn secondary" id="add-phase" style="margin-top:10px">+ Add a phase</button>
    </div>

    <div class="card">
      <h2>⚡ Quick plan: bulk, then cut</h2>
      <p class="muted small" style="margin-top:-4px">Build muscle now, then lean out for summer.</p>
      <div class="grid2">
        <label class="field"><span>💪 Bulk until</span><input type="date" id="q-bulk" value="${bulkEnd}"></label>
        <label class="field"><span>🔥 Then cut until</span><input type="date" id="q-cut" value="${cutEnd}"></label>
      </div>
      <div id="q-preview" class="small muted" style="margin:-2px 2px 12px"></div>
      <label class="switch"><span>Replace my current phases</span><input type="checkbox" id="q-replace" ${S.phases.length ? "" : "checked"}></label>
      <button class="btn" id="q-go">Create this plan</button>
    </div>

    <div class="card">
      <h2>Your body</h2>
      <p class="muted small" style="margin-top:-4px">Used to calculate your numbers. Update your weight every week or two.</p>
      <div class="seg" id="sex">
        <button data-v="male" class="${pr.sex === "male" ? "on" : ""}">Male</button>
        <button data-v="female" class="${pr.sex === "female" ? "on" : ""}">Female</button>
      </div>
      <div class="grid2">
        <label class="field"><span>Weight (kg)</span><input type="number" inputmode="decimal" id="p-weight" value="${pr.weight}"></label>
        <label class="field"><span>Height (cm)</span><input type="number" inputmode="decimal" id="p-height" value="${pr.height}"></label>
        <label class="field"><span>Age</span><input type="number" inputmode="numeric" id="p-age" value="${pr.age}"></label>
        <label class="field"><span>Activity</span><select id="p-act">${Object.entries(
          P.ACTIVITY,
        )
          .map(
            ([k, a]) =>
              `<option value="${k}" ${pr.activity === k ? "selected" : ""}>${a.label}</option>`,
          )
          .join("")}</select></label>
      </div>
      <p class="muted small" style="margin:0 2px">${esc(P.ACTIVITY[pr.activity]?.detail || "")} · Maintenance ≈ <b>${fmt(tdee)} kcal</b>/day</p>
    </div>

    <div class="card">
      <h2>Fixed daily goal</h2>
      <p class="muted small" style="margin-top:-4px">Used on days without a phase.</p>
      <div class="grid2">
        <label class="field"><span>Calories</span><input type="number" inputmode="decimal" data-goal="calories" value="${S.goal.calories}"></label>
        <label class="field"><span class="c-p">Protein (g)</span><input type="number" inputmode="decimal" data-goal="protein" value="${S.goal.protein}"></label>
        <label class="field"><span class="c-c">Carbs (g)</span><input type="number" inputmode="decimal" data-goal="carbs" value="${S.goal.carbs}"></label>
        <label class="field"><span class="c-f">Fat (g)</span><input type="number" inputmode="decimal" data-goal="fat" value="${S.goal.fat}"></label>
      </div>
      <p class="muted small" id="goal-hint" style="margin:0 2px"></p>
    </div>`;

  // phases
  $("#add-phase").onclick = () => openPhaseEditor(null);
  $$("[data-phase]").forEach(
    (b) =>
      (b.onclick = () =>
        openPhaseEditor(S.phases.find((p) => p.id === b.dataset.phase))),
  );

  // quick plan
  const qPreview = () => {
    const bulk = P.targetsForKind("bulk", pr);
    const cut = P.targetsForKind("cut", pr);
    const be = $("#q-bulk").value;
    const ce = $("#q-cut").value;
    const ok = be && ce && be >= S.today && ce > be;
    $("#q-preview").innerHTML = ok
      ? `💪 Today → ${shortDate(be)}: <b>${fmt(bulk.calories)} kcal</b>, ${fmt(bulk.protein)}g protein<br>🔥 ${shortDate(P.addDays(be, 1))} → ${shortDate(ce)}: <b>${fmt(cut.calories)} kcal</b>, ${fmt(cut.protein)}g protein`
      : `<span class="over">The cut must end after the bulk, and the bulk can't end in the past.</span>`;
    $("#q-go").disabled = !ok;
  };
  $("#q-bulk").oninput = qPreview;
  $("#q-cut").oninput = qPreview;
  qPreview();
  $("#q-go").onclick = () => {
    const be = $("#q-bulk").value;
    const ce = $("#q-cut").value;
    if ($("#q-replace").checked) S.phases = [];
    S.phases.push({
      id: uid(),
      kind: "bulk",
      start: S.today,
      end: be,
      custom: null,
    });
    S.phases.push({
      id: uid(),
      kind: "cut",
      start: P.addDays(be, 1),
      end: ce,
      custom: null,
    });
    savePhases();
    toast("Plan created ✓");
    renderPlan();
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  // profile
  $$("#sex button").forEach(
    (b) =>
      (b.onclick = () => (
        (S.profile.sex = b.dataset.v),
        saveProfile(),
        renderPlan()
      )),
  );
  const bindNum = (id, key) =>
    ($(id).onchange = (e) => {
      const v = num(e.target.value);
      if (v > 0) {
        S.profile[key] = v;
        saveProfile();
      }
      renderPlan();
    });
  bindNum("#p-weight", "weight");
  bindNum("#p-height", "height");
  bindNum("#p-age", "age");
  $("#p-act").onchange = (e) => (
    (S.profile.activity = e.target.value),
    saveProfile(),
    renderPlan()
  );

  // fixed goal
  const goalHint = () => {
    const g = S.goal;
    const calc = g.protein * 4 + g.carbs * 4 + g.fat * 9;
    $("#goal-hint").textContent =
      `Your macros add up to ${fmt(calc)} kcal${Math.abs(calc - g.calories) > 100 ? ` (goal is ${fmt(g.calories)})` : " ✓"}`;
  };
  $$("[data-goal]").forEach(
    (inp) =>
      (inp.oninput = () => {
        S.goal[inp.dataset.goal] = num(inp.value);
        saveGoal();
        goalHint();
      }),
  );
  goalHint();
}

function openPhaseEditor(existing) {
  const ph = existing
    ? { ...existing }
    : {
        id: uid(),
        kind: "bulk",
        start: S.today,
        end: P.addDays(P.nextMonthDay(3, 1), -1),
        custom: null,
      };
  const draw = (sheet) => {
    const calc = P.targetsForKind(ph.kind, S.profile);
    const shown = ph.custom || calc;
    $(".sheet-body", sheet).innerHTML = `
      <div class="seg" id="kind">${Object.entries(P.PHASES)
        .map(
          ([k, v]) =>
            `<button data-k="${k}" class="${ph.kind === k ? "on" : ""}">${v.emoji} ${v.short}</button>`,
        )
        .join("")}</div>
      <p class="muted small" style="margin:-4px 4px 12px">${P.PHASES[ph.kind].summary}</p>
      <div class="grid2">
        <label class="field"><span>Starts</span><input type="date" id="ph-start" value="${ph.start}"></label>
        <label class="field"><span>Ends (last day)</span><input type="date" id="ph-end" value="${ph.end}"></label>
      </div>
      <label class="switch"><span>Use my own numbers</span><input type="checkbox" id="ph-custom" ${ph.custom ? "checked" : ""}></label>
      ${
        ph.custom
          ? `<div class="grid2">
          <label class="field"><span>Calories</span><input type="number" inputmode="decimal" data-c="calories" value="${r0(shown.calories)}"></label>
          <label class="field"><span class="c-p">Protein (g)</span><input type="number" inputmode="decimal" data-c="protein" value="${r0(shown.protein)}"></label>
          <label class="field"><span class="c-c">Carbs (g)</span><input type="number" inputmode="decimal" data-c="carbs" value="${r0(shown.carbs)}"></label>
          <label class="field"><span class="c-f">Fat (g)</span><input type="number" inputmode="decimal" data-c="fat" value="${r0(shown.fat)}"></label></div>`
          : `<div class="card" style="margin-bottom:12px"><div class="muted small">Calculated for your body</div>${targetsBox(calc)}
             <p class="muted small" style="margin:10px 2px 0">${weeklyText(calc.calories)}</p></div>`
      }
      <p class="over small" id="ph-err" style="margin:0 4px 10px"></p>
      <button class="btn" id="ph-save">Save phase</button>
      ${existing ? `<button class="btn danger" id="ph-del">Delete phase</button>` : ""}`;

    $$("#kind button", sheet).forEach(
      (b) => (b.onclick = () => ((ph.kind = b.dataset.k), draw(sheet))),
    );
    $("#ph-start", sheet).oninput = (e) => (ph.start = e.target.value);
    $("#ph-end", sheet).oninput = (e) => (ph.end = e.target.value);
    $("#ph-custom", sheet).onchange = (e) => {
      ph.custom = e.target.checked
        ? { ...P.targetsForKind(ph.kind, S.profile) }
        : null;
      draw(sheet);
    };
    $$("[data-c]", sheet).forEach(
      (inp) =>
        (inp.oninput = () => (ph.custom[inp.dataset.c] = num(inp.value))),
    );
    $("#ph-save", sheet).onclick = () => {
      if (!ph.start || !ph.end || ph.end < ph.start) {
        $("#ph-err", sheet).textContent =
          "The end date must be on or after the start date.";
        return;
      }
      S.phases = S.phases.filter((p) => p.id !== ph.id).concat([ph]);
      savePhases();
      closeSheet();
      toast("Phase saved ✓");
      renderPlan();
    };
    $("#ph-del", sheet)?.addEventListener("click", () => {
      if (!confirm("Delete this phase?")) return;
      S.phases = S.phases.filter((p) => p.id !== ph.id);
      savePhases();
      closeSheet();
      renderPlan();
    });
  };
  openSheet(existing ? "Edit phase" : "New phase", "", draw);
}

// ---------------------------------------------------------------- SETTINGS

function renderSettings() {
  const key = getKey();
  $("#view").innerHTML = `
    <div class="top"><div><h1>Settings</h1><div class="sub">MacroSnap</div></div></div>

    <div class="card">
      <h2>🔑 Free Gemini key</h2>
      <p class="muted small" style="margin-top:-4px">Photo analysis uses Google's Gemini on its free tier, so it costs nothing.</p>
      <ol class="small" style="padding-left:20px;margin:0 0 12px">
        <li>Open <a class="link" href="https://aistudio.google.com/apikey" target="_blank" rel="noopener">aistudio.google.com/apikey</a> and sign in with a Google account</li>
        <li>Tap <b>Create API key</b> (don't add billing, so it stays free)</li>
        <li>Copy the key and paste it here</li>
      </ol>
      <label class="field"><span>API key</span><input type="password" id="key" value="${esc(key)}" placeholder="AIza…" autocomplete="off" autocapitalize="off" spellcheck="false"></label>
      <button class="btn" id="key-save">Save & test key</button>
      <p class="small" id="key-status" style="margin:10px 4px 0">${key ? `<span class="muted">Key saved${lastModel() ? ` · last used model: ${esc(lastModel())}` : ""}</span>` : ""}</p>
      <p class="muted small" style="margin:10px 4px 0">The key and your food log stay on this phone. Only the photo (or description) is sent to Google for analysis. On the free tier Google may use what you send to improve its models.</p>
    </div>

    <div class="card">
      <h2>💾 Backup</h2>
      <p class="muted small" style="margin-top:-4px">Your log lives only on this phone. Export a backup now and then (for example to iCloud Drive).</p>
      <button class="btn secondary" id="export">Export backup</button>
      <button class="btn secondary" id="import">Import backup</button>
    </div>

    <div class="card">
      <h2>📤 Share with friends</h2>
      <p class="muted small" style="margin-top:-4px">Free for them too. Their meals stay on their own phone.</p>
      <button class="btn secondary" id="share-app">Share MacroSnap</button>
    </div>

    <div class="card">
      <h2>📱 Add to your Home Screen</h2>
      <p class="small muted" style="margin:0">In Safari, tap <b>Share</b> → <b>Add to Home Screen</b>. MacroSnap then opens full-screen like a normal app.</p>
    </div>

    <div class="card">
      <h2>About the numbers</h2>
      <p class="small muted" style="margin:0">Photo estimates are typically within 10–20%, like Cal AI. For the best results, photograph from above with the whole plate in view, and use the note field to add things the camera can't see (oil, sauce, grams). Targets use the Mifflin-St Jeor formula. This is not medical advice.</p>
    </div>

    <button class="btn danger" id="wipe">Delete all my data</button>`;

  $("#key-save").onclick = async () => {
    const k = $("#key").value.trim();
    const status = $("#key-status");
    if (!k) {
      setKey("");
      status.innerHTML = `<span class="muted">Key removed</span>`;
      return;
    }
    setKey(k);
    status.innerHTML = `<span class="muted">Testing…</span>`;
    try {
      const models = await testKey(k);
      status.innerHTML = `<span style="color:var(--good)">✓ Key works.</span> <span class="muted">Will use ${esc(models[0])}${models.length > 1 ? ` (+${models.length - 1} backups)` : ""}.</span>`;
    } catch (e) {
      status.innerHTML = `<span class="over">${esc(e.message)}</span>`;
    }
  };

  $("#share-app").onclick = shareApp;

  $("#export").onclick = async () => {
    const data = {
      app: "MacroSnap",
      version: 1,
      exported: new Date().toISOString(),
      profile: S.profile,
      goal: S.goal,
      phases: S.phases,
      entries: (await db.allEntries()).map(({ upload, ...rest }) => rest),
    };
    const blob = new Blob([JSON.stringify(data)], { type: "application/json" });
    const file = new File([blob], `macrosnap-backup-${S.today}.json`, {
      type: "application/json",
    });
    if (navigator.canShare?.({ files: [file] })) {
      try {
        await navigator.share({ files: [file], title: "MacroSnap backup" });
        return;
      } catch (e) {
        if (e.name === "AbortError") return;
      }
    }
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = file.name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  };

  $("#import").onclick = () => $("#import-input").click();

  $("#wipe").onclick = async () => {
    if (
      !confirm(
        "Delete every meal, your plan and your settings from this phone? This can't be undone (unless you exported a backup).",
      )
    )
      return;
    await db.clearEntries();
    for (const k of Object.keys(localStorage))
      if (k.startsWith("ms.")) localStorage.removeItem(k);
    location.reload();
  };
}

$("#import-input").addEventListener("change", async (ev) => {
  const file = ev.target.files?.[0];
  ev.target.value = "";
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    if (data.app !== "MacroSnap" || !Array.isArray(data.entries))
      throw new Error("not a MacroSnap backup");
    if (
      !confirm(
        `Import ${data.entries.length} meals and the plan from this backup? Meals already on this phone are kept.`,
      )
    )
      return;
    await db.putMany(data.entries);
    if (data.profile) ((S.profile = data.profile), saveProfile());
    if (data.goal) ((S.goal = data.goal), saveGoal());
    if (Array.isArray(data.phases)) ((S.phases = data.phases), savePhases());
    toast(`Imported ${data.entries.length} meals ✓`);
    render();
  } catch (e) {
    toast("That file isn't a MacroSnap backup");
  }
});

// ---------------------------------------------------------------- FEEDBACK & SHARING

const FACES = ["😞", "😕", "😐", "🙂", "😍"];
const STATUS_LABEL = {
  sending: "⏳ Waiting to send",
  failed: "⚠️ Couldn't be sent",
  new: "📬 Sent to Jakob",
  useful: "👍 Jakob found this useful",
  "not useful": "🙏 Jakob read it",
  done: "✅ Jakob changed this in the app",
};
S.fbFilter = "new";
S.inbox = null; // { items, stats, sheet } once loaded (owner only)

async function shareApp() {
  const url = FB.shareLink();
  const text =
    "I'm using MacroSnap: snap a photo of your food and it counts calories, protein, carbs and fat. Free, no account. Open it in Safari, tap Share → Add to Home Screen, then add a free Gemini key in Settings.";
  if (navigator.share) {
    try {
      await navigator.share({ title: "MacroSnap", text, url });
      return;
    } catch (e) {
      if (e.name === "AbortError") return;
    }
  }
  try {
    await navigator.clipboard.writeText(`${text}\n${url}`);
    toast("Link copied, paste it in a chat");
  } catch {
    prompt("Copy this link", url);
  }
}

const fbDate = (iso) => {
  const d = new Date(iso);
  return isNaN(d)
    ? ""
    : d.toLocaleDateString("en-GB", { day: "numeric", month: "short" }) +
        " " +
        d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
};

function renderFeedback() {
  const owner = !!FB.ownerCode();
  const sent = FB.sentItems();
  let rating = 0;

  $("#view").innerHTML = `
    <div class="top"><div><h1>Feedback</h1><div class="sub">${owner ? "Your inbox and your friends' ideas" : "Tell Jakob what you'd change"}</div></div></div>

    ${owner ? `<div id="inbox"><div class="card"><p class="muted small" style="margin:0">Loading your inbox…</p></div></div>` : ""}

    <div class="card">
      <h2>📤 Share with friends</h2>
      <p class="muted small" style="margin-top:-4px">Send MacroSnap to a friend. It's free for them too: each person uses their own free Gemini key, and their meals stay on their own phone.</p>
      <button class="btn" id="share">Share MacroSnap</button>
    </div>

    <div class="card">
      <h2>💬 Give feedback</h2>
      <p class="muted small" style="margin-top:-4px">What works, what's annoying, what's missing? It goes straight to Jakob.</p>
      <div class="faces" id="faces">${FACES.map((f, i) => `<button data-rate="${i + 1}" aria-label="${i + 1} of 5">${f}</button>`).join("")}</div>
      <label class="field"><span>What do you like?</span><textarea id="fb-likes" rows="2" placeholder="e.g. the photo analysis is fast"></textarea></label>
      <label class="field"><span>What don't you like?</span><textarea id="fb-dislikes" rows="2" placeholder="e.g. I can't find where to change my goal"></textarea></label>
      <label class="field"><span>What would you change or add?</span><textarea id="fb-change" rows="3" placeholder="e.g. a barcode scanner, water tracking…"></textarea></label>
      <label class="field"><span>Your name (optional)</span><input type="text" id="fb-name" value="${esc(FB.myName())}" placeholder="So Jakob knows who it's from" autocomplete="given-name"></label>
      <button class="btn" id="fb-send">Send feedback</button>
    </div>

    ${
      sent.length
        ? `<div class="section-title">Your feedback</div>
      ${sent
        .map(
          (s) => `<div class="card fb-mine">
        <div class="fb-head"><span>${s.rating ? FACES[s.rating - 1] : "💬"} ${esc(fbDate(s.time))}</span><span class="fb-status st-${esc(String(s.status).replace(" ", "-"))}">${esc(STATUS_LABEL[s.status] || s.status)}</span></div>
        <p class="small" style="margin:6px 0 0">${esc([s.likes, s.dislikes, s.change].filter(Boolean).join(" · "))}</p></div>`,
        )
        .join("")}`
        : ""
    }

    <div class="card">
      <h2>🔒 Privacy</h2>
      <p class="muted small" style="margin-top:-4px">Your meals, photos, goals and key never leave this phone. Nobody can see what you eat, not even Jakob.</p>
      <label class="switch"><span>Share anonymous usage counts<small class="muted" style="display:block;font-weight:400">Only numbers like "3 meals today, 2 by photo", once in a while, without your name.</small></span><input type="checkbox" id="stats-on" ${FB.statsOn() ? "checked" : ""}></label>
    </div>

    <button class="owner-link" id="owner">${owner ? "Inbox settings" : "Are you Jakob? Open the inbox"}</button>`;

  $("#share").onclick = shareApp;
  $$("#faces button").forEach(
    (b) =>
      (b.onclick = () => {
        rating = Number(b.dataset.rate);
        $$("#faces button").forEach((x) =>
          x.classList.toggle("on", Number(x.dataset.rate) === rating),
        );
      }),
  );
  $("#fb-send").onclick = async () => {
    const likes = $("#fb-likes").value,
      dislikes = $("#fb-dislikes").value,
      change = $("#fb-change").value,
      name = $("#fb-name").value;
    if (!likes.trim() && !dislikes.trim() && !change.trim())
      return toast("Write at least one thing first");
    FB.setMyName(name.trim());
    $("#fb-send").disabled = true;
    const sentNow = await FB.sendFeedback({
      name,
      rating,
      likes,
      dislikes,
      change,
    });
    toast(
      sentNow
        ? "Thanks! Sent to Jakob 🙌"
        : "Thanks! It will be sent as soon as possible",
    );
    if (S.tab === "feedback") renderFeedback();
  };
  $("#stats-on").onchange = (e) => {
    FB.setStatsOn(e.target.checked);
    toast(e.target.checked ? "Thanks for helping!" : "Usage counts turned off");
  };
  $("#owner").onclick = openOwner;

  if (sent.length)
    FB.refreshMine().then(() => {
      if (S.tab !== "feedback") return;
      const changed = FB.sentItems().some(
        (s, i) => s.status !== sent[i]?.status,
      );
      if (changed) renderFeedback();
    });
  if (owner) loadInbox();
}

// ---- owner inbox

async function loadInbox(force) {
  if (!S.inbox || force) {
    try {
      S.inbox = await FB.listInbox();
    } catch (e) {
      const box = $("#inbox");
      if (box)
        box.innerHTML = `<div class="card"><p class="small over" style="margin:0">Couldn't load the inbox: ${esc(e.message)}</p><button class="btn secondary" id="inbox-retry" style="margin-top:10px">Try again</button></div>`;
      $("#inbox-retry")?.addEventListener("click", () => loadInbox(true));
      return;
    }
  }
  drawInbox();
}

function usageSummary(stats) {
  const today = S.today;
  const weekAgo = P.addDays(today, -6);
  const users = new Set(stats.map((r) => r.user));
  const week = stats.filter((r) => r.day >= weekAgo && r.day <= today);
  const sum = (k) => week.reduce((a, r) => a + (r[k] || 0), 0);
  const latest = {};
  for (const r of stats) latest[r.user] = r;
  const L = Object.values(latest);
  return {
    total: users.size,
    today: new Set(
      stats.filter((r) => r.day === today && r.meals > 0).map((r) => r.user),
    ).size,
    week: new Set(week.filter((r) => r.meals > 0).map((r) => r.user)).size,
    meals: sum("meals"),
    photo: sum("photo"),
    text: sum("text"),
    manual: sum("manual"),
    withKey: L.filter((r) => r.hasKey).length,
    withPlan: L.filter((r) => r.hasPlan).length,
  };
}

function drawInbox() {
  const box = $("#inbox");
  if (!box || !S.inbox) return;
  const items = S.inbox.items || [];
  const u = usageSummary(S.inbox.stats || []);
  const count = (f) =>
    f === "all" ? items.length : items.filter((i) => i.status === f).length;
  const filters = [
    ["new", "New"],
    ["useful", "Useful"],
    ["not useful", "Not useful"],
    ["done", "Done"],
    ["all", "All"],
  ];
  const shown = items.filter(
    (i) => S.fbFilter === "all" || i.status === S.fbFilter,
  );
  const pct = (n) => (u.meals ? Math.round((n / u.meals) * 100) + "%" : "–");

  box.innerHTML = `
    <div class="card">
      <h2>📊 How friends use it</h2>
      <div class="stat-grid">
        <div><b>${u.today}</b><span>active today</span></div>
        <div><b>${u.week}</b><span>active this week</span></div>
        <div><b>${u.total}</b><span>people in total</span></div>
      </div>
      <p class="small" style="margin:12px 2px 0"><b>${fmt(u.meals)}</b> meals logged this week · 📷 ${pct(u.photo)} photo · ✍️ ${pct(u.text)} described · ➕ ${pct(u.manual)} manual</p>
      <p class="muted small" style="margin:6px 2px 0">${u.withKey} of ${u.total} added a Gemini key · ${u.withPlan} made a bulk/cut plan</p>
    </div>

    <div class="section-title" style="display:flex;justify-content:space-between;align-items:center">Inbox <button class="pill-btn" id="inbox-refresh" style="font-size:13px;padding:5px 12px">Refresh</button></div>
    <div class="fb-filters">${filters
      .map(
        ([f, l]) =>
          `<button data-f="${f}" class="${S.fbFilter === f ? "on" : ""}">${l}<span>${count(f)}</span></button>`,
      )
      .join("")}</div>
    ${
      shown.length
        ? shown
            .map(
              (i) => `<div class="card fb-item" data-id="${esc(i.id)}">
        <div class="fb-head"><b>${esc(i.name || "Anonymous")}</b><span class="muted small">${i.rating ? FACES[i.rating - 1] + " " : ""}${esc(fbDate(i.time))}</span></div>
        ${i.likes ? `<p class="fb-q"><span>👍 Likes</span>${esc(i.likes)}</p>` : ""}
        ${i.dislikes ? `<p class="fb-q"><span>👎 Doesn't like</span>${esc(i.dislikes)}</p>` : ""}
        ${i.change ? `<p class="fb-q"><span>✏️ Would change</span>${esc(i.change)}</p>` : ""}
        <div class="fb-actions">
          <button data-mark="useful" class="${i.status === "useful" ? "on" : ""}">👍 Useful</button>
          <button data-mark="not useful" class="${i.status === "not useful" ? "on" : ""}">👎 Not useful</button>
          <button data-mark="done" class="${i.status === "done" ? "on" : ""}">✅ Done</button>
        </div></div>`,
            )
            .join("")
        : `<div class="empty" style="padding:24px 10px"><div class="big">📭</div>${items.length ? "Nothing here." : "No feedback yet. Share the app with friends to get some."}</div>`
    }`;

  $("#inbox-refresh").onclick = () => loadInbox(true);
  $$(".fb-filters button").forEach(
    (b) => (b.onclick = () => ((S.fbFilter = b.dataset.f), drawInbox())),
  );
  $$(".fb-item [data-mark]").forEach(
    (b) =>
      (b.onclick = async () => {
        const id = b.closest(".fb-item").dataset.id;
        const item = items.find((x) => x.id === id);
        const before = item.status;
        const status = before === b.dataset.mark ? "new" : b.dataset.mark; // tap again to undo
        item.status = status;
        drawInbox();
        try {
          await FB.markItem(id, status);
          if (status !== "new")
            toast(`Marked as ${status}`, {
              label: "Undo",
              run: async () => {
                item.status = before;
                drawInbox();
                await FB.markItem(id, before).catch(() => {});
              },
            });
        } catch (e) {
          item.status = before;
          drawInbox();
          toast("Couldn't save: " + e.message);
        }
      }),
  );
}

// ---- owner setup (Jakob only)

function openOwner() {
  const owner = !!FB.ownerCode();
  if (owner) {
    openSheet(
      "Inbox settings",
      `
      <p class="small">This phone is the owner of the feedback inbox. Feedback and usage counts are stored in a Google Sheet in your own Google Drive${S.inbox?.sheet ? ` (<a class="link" href="${esc(S.inbox.sheet)}" target="_blank" rel="noopener">open the sheet</a>)` : ""}.</p>
      <label class="field"><span>Owner code (to open the inbox on another phone)</span><input type="text" readonly value="${esc(FB.ownerCode())}" onclick="this.select()"></label>
      <button class="btn secondary" id="o-copy">Copy owner code</button>
      <button class="btn danger" id="o-leave">Close the inbox on this phone</button>`,
      (sheet) => {
        $("#o-copy", sheet).onclick = async () => {
          try {
            await navigator.clipboard.writeText(FB.ownerCode());
            toast("Owner code copied, keep it somewhere safe");
          } catch {}
        };
        $("#o-leave", sheet).onclick = () => {
          if (
            !confirm(
              "Close the inbox on this phone? Keep your owner code to open it again.",
            )
          )
            return;
          FB.setOwnerCode("");
          S.inbox = null;
          closeSheet();
          renderFeedback();
        };
      },
    );
    return;
  }

  let script = "";
  fetch("apps-script/Code.gs")
    .then((r) => r.text())
    .then((t) => (script = t))
    .catch(() => {});
  const hasInbox = !!FB.inboxUrl();
  openSheet(
    "Your feedback inbox",
    `
    <p class="small">Your friends' feedback goes to a free Google Sheet in <b>your own</b> Google Drive. Only this phone can read it. Set it up once (easiest on a computer):</p>
    <ol class="small" style="padding-left:20px;margin:0 0 12px">
      <li><button class="link" id="o-script">Copy the inbox script</button></li>
      <li>Open <a class="link" href="https://script.new" target="_blank" rel="noopener">script.new</a> (with your own Google account), paste it over the sample code and press Save</li>
      <li><b>Deploy → New deployment</b> → type <b>Web app</b>, Execute as <b>Me</b>, Who has access <b>Anyone</b> → Deploy → allow access</li>
      <li>Copy the <b>Web app URL</b> and paste it here</li>
    </ol>
    <label class="field"><span>Web app URL</span><input type="text" id="o-url" value="${esc(FB.inboxUrl())}" placeholder="https://script.google.com/macros/s/…/exec" autocapitalize="off" spellcheck="false"></label>
    <button class="btn" id="o-connect">Connect inbox</button>
    <p class="small" id="o-status" style="margin:10px 4px 0"></p>
    ${
      hasInbox
        ? `<div class="section-title" style="margin-top:18px">Already set up?</div>
    <label class="field"><span>Owner code</span><input type="text" id="o-code" placeholder="Your owner code" autocapitalize="off" spellcheck="false"></label>
    <button class="btn secondary" id="o-open">Open inbox with code</button>`
        : ""
    }`,
    (sheet) => {
      const status = $("#o-status", sheet);
      $("#o-script", sheet).onclick = async () => {
        if (!script) return toast("Still loading, tap again");
        try {
          await navigator.clipboard.writeText(script);
          toast("Script copied ✓");
        } catch {
          prompt("Copy this script", script);
        }
      };
      $("#o-connect", sheet).onclick = async () => {
        const url = $("#o-url", sheet).value.trim();
        if (
          !/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(url)
        )
          return (status.innerHTML = `<span class="over">That doesn't look like a Web app URL. It starts with https://script.google.com/macros/s/ and ends with /exec</span>`);
        status.innerHTML = `<span class="muted">Connecting…</span>`;
        try {
          await FB.claimInbox(url, FB.newOwnerCode());
          closeSheet();
          toast("Inbox connected ✓");
          await syncFeedback();
          renderFeedback();
        } catch (e) {
          status.innerHTML = `<span class="over">${esc(e.message)}</span>`;
        }
      };
      $("#o-open", sheet)?.addEventListener("click", async () => {
        const code = $("#o-code", sheet).value.trim();
        if (!code) return;
        FB.setOwnerCode(code);
        try {
          S.inbox = await FB.listInbox();
          closeSheet();
          renderFeedback();
        } catch (e) {
          FB.setOwnerCode("");
          status.innerHTML = `<span class="over">${esc(e.message)}</span>`;
        }
      });
    },
  );
}

// ---- background: send queued feedback + anonymous counts

async function syncFeedback() {
  try {
    await FB.flushQueue();
    if (!FB.statsOn() || !FB.inboxUrl()) return;
    const all = await db.allEntries();
    const today = all.filter((e) => e.day === S.today && !e.status);
    const kind = (e) =>
      e.text ? "text" : e.thumb || e.items?.length ? "photo" : "manual";
    FB.sendStats({
      day: S.today,
      meals: today.length,
      photo: today.filter((e) => kind(e) === "photo").length,
      text: today.filter((e) => kind(e) === "text").length,
      manual: today.filter((e) => kind(e) === "manual").length,
      daysUsed: new Set(all.map((e) => e.day)).size,
      hasKey: !!getKey(),
      hasPlan: S.phases.length > 0,
    });
  } catch {}
}
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") syncFeedback();
});
window.addEventListener("online", syncFeedback);

// ---- first start: a short welcome for friends who just opened the link

function maybeWelcome() {
  if (load("ms.welcomed", false) || getKey()) return;
  save("ms.welcomed", true);
  const standalone =
    navigator.standalone || matchMedia("(display-mode: standalone)").matches;
  openSheet(
    "Welcome to MacroSnap 👋",
    `
    <p class="small" style="margin-top:0">Snap a photo of your food and see the calories, protein, carbs and fat. Free, no account.</p>
    <ol class="small welcome-steps">
      ${standalone ? "" : `<li><b>Add it to your Home Screen:</b> in Safari tap Share → Add to Home Screen, then open it from there.</li>`}
      <li><b>Get your free Gemini key</b> (1 minute) and paste it in Settings. That's what reads your photos.</li>
      <li><b>Set your goal</b> in Plan: calories and protein, or a bulk/cut plan.</li>
    </ol>
    <p class="muted small">Your meals stay on your phone. Ideas or annoyances? Tell Jakob in the Feedback tab.</p>
    <button class="btn" id="w-key">Add my free key</button>
    <button class="btn secondary" id="w-later">Look around first</button>`,
    (sheet) => {
      $("#w-key", sheet).onclick = () => (closeSheet(), setTab("settings"));
      $("#w-later", sheet).onclick = closeSheet;
    },
  );
}
// ---------------------------------------------------------------- start

if ("serviceWorker" in navigator && location.protocol === "https:") {
  navigator.serviceWorker.register("sw.js").catch(() => {});
}
navigator.storage?.persist?.().catch(() => {});
setTab("today");
resumePending();
syncFeedback();
maybeWelcome();
