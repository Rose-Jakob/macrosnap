// Food photo -> calories & macros with Google's Gemini API (free tier key from aistudio.google.com/apikey).
// The key is stored only on this phone and sent only to generativelanguage.googleapis.com.
//
// Gemini model names change often, so the app asks Google which models this key can use, prefers stable
// "flash" models, and moves on to the next one when a model is missing or its free quota is used up.

const BASE = "https://generativelanguage.googleapis.com/v1beta";
const FALLBACK_MODELS = [
  "gemini-3.6-flash",
  "gemini-3.8-flash",
  "gemini-3.5-flash-lite",
  "gemini-3.1-flash-lite",
  "gemini-3-flash-preview",
  "gemini-2.5-flash",
];
const TIMEOUT_MS = 60000;

const LS_MODELS = "ms.gemini.models";
const LS_MODE = "ms.gemini.mode";
const LS_NOTHINK = "ms.gemini.nothink";

export const getKey = () => localStorage.getItem("ms.gemini.key") || "";
export const setKey = (k) => {
  localStorage.setItem("ms.gemini.key", k.trim());
  localStorage.removeItem(LS_MODELS);
};
export const lastModel = () =>
  localStorage.getItem("ms.gemini.lastModel") || "";

const SCHEMA = {
  type: "object",
  properties: {
    is_food: { type: "boolean" },
    meal_name: { type: "string" },
    items: {
      type: "array",
      items: {
        type: "object",
        properties: {
          name: { type: "string" },
          portion: { type: "string" },
          grams: { type: "number" },
          calories: { type: "number" },
          protein_g: { type: "number" },
          carbs_g: { type: "number" },
          fat_g: { type: "number" },
        },
        required: [
          "name",
          "portion",
          "grams",
          "calories",
          "protein_g",
          "carbs_g",
          "fat_g",
        ],
      },
    },
    confidence: { type: "string", enum: ["low", "medium", "high"] },
    notes: { type: "string" },
  },
  required: ["is_food", "meal_name", "items", "confidence", "notes"],
};

const INSTRUCTIONS = `You are an expert sports nutritionist estimating what is in a meal.
Identify every separate food or drink that is being eaten and estimate each portion using visual cues
(a dinner plate is about 26 cm, a fork about 19 cm, a hand, the packaging). Use standard nutrition database values
(NEVO / USDA). Include hidden calories you can reasonably expect: cooking oil, butter, sauces, dressings, sugar in drinks.
Be realistic, do not lowball. If a nutrition label is visible, use it. If the user adds a note, it overrides what you see.
Closed jars, tubs or supplement containers in the background are not part of the meal unless the user says so.
Give short English names. "portion" is a human description such as "1 slice" or "150 g".
If there is no food or drink at all, set is_food to false and items to an empty list.
Answer with JSON only, exactly in this shape:
{"is_food": true, "meal_name": "...", "items": [{"name": "...", "portion": "...", "grams": 0, "calories": 0, "protein_g": 0, "carbs_g": 0, "fat_g": 0}], "confidence": "low|medium|high", "notes": "one short sentence"}`;

export class GeminiError extends Error {
  constructor(
    message,
    {
      status = 0,
      retryNextModel = false,
      badConfig = false,
      network = false,
    } = {},
  ) {
    super(message);
    this.status = status;
    this.retryNextModel = retryNextModel;
    this.badConfig = badConfig;
    /** true when the connection dropped (e.g. the app was closed mid-request): safe to retry later */
    this.network = network;
  }
}

async function request(path, key, body) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  let res, text;
  try {
    res = await fetch(`${BASE}/${path}`, {
      method: body ? "POST" : "GET",
      headers: {
        "x-goog-api-key": key,
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: ctrl.signal,
    });
    text = await res.text();
  } catch (e) {
    if (ctrl.signal.aborted)
      throw new GeminiError("Google took too long to answer.", {
        network: true,
      });
    throw new GeminiError("The connection was lost.", { network: true });
  } finally {
    clearTimeout(timer);
  }
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {}
  if (!res.ok) {
    const msg =
      data?.error?.message || text.slice(0, 200) || `HTTP ${res.status}`;
    const status = res.status;
    if (status === 400 && /api key/i.test(msg))
      throw new GeminiError(
        "Your Gemini API key is not valid. Check it in Settings.",
        { status },
      );
    if (status === 401 || status === 403)
      throw new GeminiError("Google refused this API key: " + msg, { status });
    if (status === 429)
      throw new GeminiError("Free limit reached for this model.", {
        status,
        retryNextModel: true,
      });
    if (status === 404)
      throw new GeminiError("Model not available: " + msg, {
        status,
        retryNextModel: true,
      });
    if (status === 400) throw new GeminiError(msg, { status, badConfig: true });
    if (status >= 500)
      throw new GeminiError(
        "Google's server had a problem, try again in a moment.",
        { status, retryNextModel: true },
      );
    throw new GeminiError(msg, { status });
  }
  return data;
}

/** Ask Google which models this key can use; rank the best free "flash" models first. */
export async function discoverModels(key = getKey(), { force = false } = {}) {
  if (!force) {
    const cached = JSON.parse(localStorage.getItem(LS_MODELS) || "null");
    if (cached?.length) return cached;
  }
  const names = [];
  try {
    let pageToken = "";
    for (let i = 0; i < 5; i++) {
      const data = await request(
        `models?pageSize=200${pageToken ? "&pageToken=" + pageToken : ""}`,
        key,
      );
      for (const m of data.models || []) {
        const methods =
          m.supportedGenerationMethods || m.supportedActions || [];
        if (methods.length && !methods.includes("generateContent")) continue;
        names.push(String(m.name || "").replace(/^models\//, ""));
      }
      pageToken = data.nextPageToken;
      if (!pageToken) break;
    }
  } catch (e) {
    if (e.status === 400 || e.status === 401 || e.status === 403 || e.network)
      throw e;
    return FALLBACK_MODELS;
  }
  const skip =
    /(image|tts|audio|live|embed|vision-only|robotics|computer|thinking-exp|customtools|native)/i;
  const version = (n) =>
    parseFloat((n.match(/gemini-(\d+(?:\.\d+)?)/) || [0, 0])[1]);
  const score = (n) =>
    (/preview|exp/i.test(n) ? 0 : 1000) + // stable first
    (/flash-lite/i.test(n) ? 0 : 100) + // full flash is more accurate than lite
    version(n);
  const flash = names
    .filter((n) => /flash/i.test(n) && !skip.test(n) && !/-\d{3}$/.test(n))
    .sort((a, b) => score(b) - score(a));
  const list = flash.length ? flash : FALLBACK_MODELS;
  localStorage.setItem(LS_MODELS, JSON.stringify(list));
  return list;
}

function extractJSON(data) {
  if (data?.promptFeedback?.blockReason)
    throw new GeminiError(
      "Google blocked this request (" + data.promptFeedback.blockReason + ").",
    );
  const parts = data?.candidates?.[0]?.content?.parts || [];
  const text = parts
    .filter((p) => !p.thought && typeof p.text === "string")
    .map((p) => p.text)
    .join("");
  if (!text)
    throw new GeminiError("Empty answer from Gemini, try again.", {
      retryNextModel: true,
    });
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end < start)
    throw new GeminiError("Gemini did not return nutrition data, try again.", {
      retryNextModel: true,
    });
  return JSON.parse(text.slice(start, end + 1));
}

// Ways to ask for JSON, strictest first. If Google rejects one (400), the next one is tried and remembered.
const FORMATS = [
  { responseMimeType: "application/json", responseJsonSchema: SCHEMA },
  { responseMimeType: "application/json", responseSchema: SCHEMA },
  { responseMimeType: "application/json" },
  {},
];

function buildBody(base, mode, think) {
  // Low thinking makes Flash answer several times faster; estimates stay good for food photos.
  const generationConfig = {
    ...FORMATS[mode],
    ...(think ? { thinkingConfig: { thinkingLevel: "low" } } : {}),
  };
  return Object.keys(generationConfig).length
    ? { ...base, generationConfig }
    : base;
}

function normalize(raw) {
  const num = (v) => (Number.isFinite(Number(v)) ? Math.max(0, Number(v)) : 0);
  const items = (Array.isArray(raw.items) ? raw.items : []).map((it) => ({
    name: String(it.name || "Food"),
    portion: String(it.portion || ""),
    grams: num(it.grams),
    calories: num(it.calories),
    protein: num(it.protein_g),
    carbs: num(it.carbs_g),
    fat: num(it.fat_g),
  }));
  return {
    isFood: raw.is_food !== false && items.length > 0,
    mealName: String(raw.meal_name || items[0]?.name || "Meal"),
    items,
    confidence: ["low", "medium", "high"].includes(raw.confidence)
      ? raw.confidence
      : "medium",
    notes: String(raw.notes || ""),
  };
}

/**
 * @param {{imageBase64?: string, text?: string, note?: string}} input
 */
export async function analyzeFood(input) {
  const key = getKey();
  if (!key)
    throw new GeminiError("Add your free Gemini API key in Settings first.");

  const parts = [];
  if (input.imageBase64)
    parts.push({
      inline_data: { mime_type: "image/jpeg", data: input.imageBase64 },
    });
  let prompt = INSTRUCTIONS;
  if (input.text)
    prompt += `\n\nThe user describes what they ate (there may be no photo): ${input.text}`;
  if (input.note)
    prompt += `\n\nExtra details from the user (these override what you see): ${input.note}`;
  parts.push({ text: prompt });
  const base = { contents: [{ role: "user", parts }] };

  const models = await discoverModels(key);
  const preferred = lastModel();
  const ordered =
    preferred && models.includes(preferred)
      ? [preferred, ...models.filter((m) => m !== preferred)]
      : models;

  let lastError = null;
  let quotaHits = 0;
  for (const model of ordered.slice(0, 6)) {
    let mode = Number(localStorage.getItem(LS_MODE) || 0);
    let think = !localStorage.getItem(LS_NOTHINK);
    while (mode < FORMATS.length) {
      try {
        const data = await request(
          `models/${model}:generateContent`,
          key,
          buildBody(base, mode, think),
        );
        const result = normalize(extractJSON(data));
        localStorage.setItem("ms.gemini.lastModel", model);
        localStorage.setItem(LS_MODE, String(mode));
        return { ...result, model };
      } catch (e) {
        if (e instanceof SyntaxError) {
          lastError = new GeminiError(
            "Gemini's answer could not be read, try again.",
            { retryNextModel: true },
          );
          break;
        }
        lastError = e;
        if (e.network) throw e; // connection dropped: the caller retries when the app is back
        if (e.badConfig) {
          if (think && /think/i.test(e.message)) {
            think = false; // this model doesn't take a thinking setting
            localStorage.setItem(LS_NOTHINK, "1");
          } else {
            mode++;
          }
          continue;
        }
        if (e.status === 429) quotaHits++;
        break;
      }
    }
    if (!(lastError?.retryNextModel || lastError?.badConfig)) break;
  }
  if (quotaHits > 0 && lastError?.status === 429) {
    throw new GeminiError(
      "You've used today's free Gemini limit. It resets daily, so try again later or log this meal manually.",
    );
  }
  throw lastError || new GeminiError("Analysis failed.");
}

/** Quick check used by the Settings screen. */
export async function testKey(key) {
  return discoverModels(key, { force: true });
}
