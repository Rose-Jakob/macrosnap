// Calorie & macro targets from body stats and plan phases (bulk / cut / maintain).
//
// Maintenance (TDEE) = Mifflin-St Jeor BMR x activity multiplier.
// Lean bulk : +10% kcal, protein 2.0 g/kg, fat >= 25% of kcal (min 0.8 g/kg)
// Cut       : -20% kcal (never below BMR), protein 2.2 g/kg, fat >= 22% of kcal (min 0.7 g/kg)
// Maintain  : maintenance kcal, protein 1.8 g/kg, fat 28% of kcal
// Carbs fill the remaining calories.

export const ACTIVITY = {
  sedentary: {
    label: "Sedentary",
    detail: "Desk job, little exercise",
    mult: 1.2,
  },
  light: {
    label: "Lightly active",
    detail: "Training 1–3× a week",
    mult: 1.375,
  },
  moderate: {
    label: "Moderately active",
    detail: "Training 3–5× a week",
    mult: 1.55,
  },
  active: { label: "Very active", detail: "Training 6–7× a week", mult: 1.725 },
  athlete: {
    label: "Athlete",
    detail: "Hard training + physical job",
    mult: 1.9,
  },
};

export const PHASES = {
  bulk: {
    label: "Lean bulk",
    short: "Bulk",
    emoji: "💪",
    color: "#16a34a",
    summary: "Build muscle: ~10% above maintenance, high protein",
  },
  cut: {
    label: "Cut",
    short: "Cut",
    emoji: "🔥",
    color: "#ea580c",
    summary: "Lose fat, keep muscle: ~20% below maintenance, extra protein",
  },
  maintain: {
    label: "Maintain",
    short: "Maintain",
    emoji: "⚖️",
    color: "#2563eb",
    summary: "Stay the same weight with solid protein",
  },
};

export function bmr(p) {
  const base = 10 * p.weight + 6.25 * p.height - 5 * p.age;
  return p.sex === "female" ? base - 161 : base + 5;
}

export function maintenance(p) {
  return bmr(p) * (ACTIVITY[p.activity]?.mult ?? 1.55);
}

export function targetsForKind(kind, p) {
  const tdee = maintenance(p);
  const w = p.weight;
  let calories, protein, fat;
  if (kind === "bulk") {
    calories = tdee * 1.1;
    protein = 2.0 * w;
    fat = Math.max(0.8 * w, (calories * 0.25) / 9);
  } else if (kind === "cut") {
    calories = Math.max(tdee * 0.8, bmr(p));
    protein = 2.2 * w;
    fat = Math.max(0.7 * w, (calories * 0.22) / 9);
  } else {
    calories = tdee;
    protein = 1.8 * w;
    fat = (calories * 0.28) / 9;
  }
  const carbs = Math.max(0, (calories - protein * 4 - fat * 9) / 4);
  return {
    calories: Math.round(calories / 10) * 10,
    protein: Math.round(protein),
    carbs: Math.round(carbs),
    fat: Math.round(fat),
  };
}

export function targetsForPhase(phase, p) {
  return phase.custom ? { ...phase.custom } : targetsForKind(phase.kind, p);
}

/** Expected body-weight change per week in kg (7700 kcal ≈ 1 kg of body weight). */
export function weeklyChangeKg(calories, p) {
  return ((calories - maintenance(p)) * 7) / 7700;
}

// Days are local "YYYY-MM-DD" strings, so they compare correctly as plain strings.
export function activePhase(day, phases) {
  return (
    phases
      .filter((ph) => ph.start <= day && day <= ph.end)
      .sort((a, b) => (a.start < b.start ? 1 : -1))[0] ?? null
  );
}

export function nextPhase(day, phases) {
  return (
    phases
      .filter((ph) => ph.start > day)
      .sort((a, b) => (a.start < b.start ? -1 : 1))[0] ?? null
  );
}

export function targetsOn(day, phases, profile, dailyGoal) {
  const phase = activePhase(day, phases);
  return phase
    ? { targets: targetsForPhase(phase, profile), phase }
    : { targets: { ...dailyGoal }, phase: null };
}

// ---- date helpers (local time) ----

export function dayKey(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function parseDay(key) {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(y, m - 1, d, 12);
}

export function addDays(key, n) {
  const d = parseDay(key);
  d.setDate(d.getDate() + n);
  return dayKey(d);
}

export function daysBetween(a, b) {
  return Math.round((parseDay(b) - parseDay(a)) / 86400000);
}

/** Next occurrence of month/day strictly after `fromKey` (e.g. the next 1 March). */
export function nextMonthDay(month, day, fromKey = dayKey()) {
  const from = parseDay(fromKey);
  let candidate = new Date(from.getFullYear(), month - 1, day, 12);
  if (candidate <= from)
    candidate = new Date(from.getFullYear() + 1, month - 1, day, 12);
  return dayKey(candidate);
}
