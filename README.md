# MacroSnap

Snap a photo of your food → calories, protein, carbs and fat, saved per day. Plan phases (lean bulk until March, then cut for summer) and the app switches your targets automatically.

- Runs in Safari on iPhone; add it to the Home Screen and it behaves like an app.
- Free: photo analysis uses Google's Gemini API free tier (key from https://aistudio.google.com/apikey, no billing).
- Your log, plan and key are stored only on your phone (IndexedDB / localStorage). Only the photo or description is sent to Google.
- No build step: plain HTML/CSS/JS modules.

## Files

| File                                      | What it does                                                                    |
| ----------------------------------------- | ------------------------------------------------------------------------------- |
| `index.html`, `styles.css`                | Layout and look                                                                 |
| `app.js`                                  | Today / Plan / Settings screens, photo flow, editing                            |
| `gemini.js`                               | Gemini request, picks an available free model, falls back on quota/model errors |
| `planner.js`                              | Maintenance calories (Mifflin-St Jeor) and bulk / cut / maintain macros         |
| `db.js`                                   | Food log in IndexedDB                                                           |
| `sw.js`, `manifest.webmanifest`, `icons/` | Home Screen app + offline                                                       |

## Targets

| Phase     | Calories                           | Protein  | Fat       | Carbs |
| --------- | ---------------------------------- | -------- | --------- | ----- |
| Lean bulk | maintenance +10%                   | 2.0 g/kg | ≥25% kcal | rest  |
| Cut       | maintenance −20% (never below BMR) | 2.2 g/kg | ≥22% kcal | rest  |
| Maintain  | maintenance                        | 1.8 g/kg | 28% kcal  | rest  |

Each phase can also use your own fixed numbers. Days without a phase use the fixed daily goal (default 2,500 kcal / 150 g protein).

## Updating

Change files, bump `VERSION` in `sw.js`, push. The phone picks up the new version the next time the app is opened online.

## Run locally

```bash
python3 -m http.server 8731
```

## Feedback from friends

The **Feedback** tab lets friends share the app, rate it and say what they like, dislike or want changed.
Feedback goes to a free Google Apps Script web app (`apps-script/Code.gs`) that writes to a Google Sheet in the owner's Drive.
The owner connects it once via Feedback → "Are you Jakob? Open the inbox"; only the phone with the owner code can read and triage it (Useful / Not useful / Done).
Friends can also leave anonymous daily usage counts on (meals per type, no food, photos or names). Meals never leave the phone.
