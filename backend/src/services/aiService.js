const { generateText } = require('ai');
const { jsonSchema } = require('ai');
const { getModel } = require('./ai/provider');
const { buildGetSparkdReference } = require('../data/getsparkdFoods');
const { normalizeAiItems } = require('../utils/countUnits');

// Food-logging AI only (Spark'd Sazon): parse what a client ate off-menu.
// Coach chat, meal planner, tips and macro calculation were removed —
// targets are entered by the client, never calculated here.

const GS_FOOD_REFERENCE = buildGetSparkdReference();

// Shared by every logging prompt (chat, photo-only, text): eating out is
// where drinks vanish from a log, and ethanol is where fake macros appear.
const DRINK_RULES = `DRINKS AND ALCOHOL (never skip them):
- Explicitly identify drinks, not just food: mimosas, margaritas, tequila and other spirits, shots, wine, champagne, beer, cocktails, coffee and lattes, juice, soda, smoothies and milk. A glass beside the plate is an item to log, not garnish.
- Count every glass, shot, can, bottle or cup that is visible or stated: two mimosas are two mimosas. Make the count clear in the item name and total the volume (e.g. "Mimosa (2 glasses)", 360 ml). Never invent refills or rounds that are not shown or stated.
- Alcohol calories are real: ethanol is about 7 kcal per gram, and the full amount belongs in calories. Ethanol itself has 0g protein, 0g carbs, 0g fat and 0g fiber. Carbs come only from what is actually there — juice, syrup, mixers, beer, residual wine sugar — so a straight tequila or vodka shot has 0g carbs. NEVER add fake carbs, fat or protein so the macros multiply out to the calories: alcohol calories will not reconcile with 4/4/9, and that is correct.
- Rough anchors: a 44 ml tequila shot is about 97 kcal with 0g macros; 150 ml of wine about 125 kcal and 4g carbs; a 355 ml regular beer about 153 kcal and 13g carbs; a 180 ml mimosa about 120 kcal and 9g carbs.
- Log coffee too: black coffee is only a few kcal, but milk, cream, sugar and syrup count. Plain water can be omitted.`;

const PHOTO_CLARITY_RULES = `WHEN THE PHOTO IS UNCLEAR:
- If the photo is too blurry, dark, cropped or ambiguous to identify the food or drinks with reasonable confidence — or no food or drink is visible at all — set confidence to "unclear", return an EMPTY items list, and say plainly in the note what you could not make out. Never invent likely items to fill the log.
- If some items are clear and others are not, log only the clear ones, set confidence to "low", and name what you left out in the note.
- "low" means the items are identifiable but portions are uncertain; "unclear" means you cannot honestly say what it is.`;

// Five photos of a multi-item meal with drinks overflowed 1024 tokens of
// structured items; the schema itself is the brake, not truncation.
const PHOTO_MAX_OUTPUT_TOKENS = 4096;

/** Photo tool output -> API result. An unclear photo is an honest
 *  done:false with no items, never an invented meal. */
function normalizePhotoResult(input = {}) {
  const items = normalizeAiItems(input.items);
  const note = typeof input.note === 'string' && input.note.trim() ? input.note.trim() : null;
  if (input.confidence === 'unclear' || !items.length) {
    const reply = note
      || 'I could not make out that meal clearly enough to log it honestly — describe it in words, or try a clearer photo.';
    return { done: false, reply, items: [], confidence: 'unclear', note: reply };
  }
  return {
    done: true, reply: input.summary, items,
    confidence: ['high', 'medium', 'low'].includes(input.confidence) ? input.confidence : 'medium',
    note,
  };
}

/**
 * Conversational meal logging — asks follow-up questions until it has enough detail,
 * then calls the ready_to_log tool to return structured food items.
 *
 * @param {string} message   - Latest user message
 * @param {Array}  history   - Prior { role, content } turns (not including this message)
 * @param {string} mealType  - 'breakfast' | 'lunch' | 'dinner' | 'snack'
 * @returns {{ done: boolean, reply: string, items?: [...] }}
 */
/** Diana takes the order like a great waitress (Jake, 2026-12-16):
 *  smart about what she asks, calm and smooth in how she speaks, no
 *  interrogation — but she keeps going until the order
 *  is actually right, not an arbitrary two questions then a guess. The
 *  cap is only a runaway brake. */
const MAX_CONVERSATION_TURNS = 8;
function followUpRules(history) {
  const asked = (Array.isArray(history) ? history : [])
    .filter((m) => m && m.role === 'assistant').length;
  if (asked >= MAX_CONVERSATION_TURNS) {
    return `This conversation has gone ${asked} turns. Do NOT ask another question. Call ready_to_log now with the full meal, using normal portions only where an amount is still missing — every amount stays editable before logging.`;
  }
  return 'Keep the conversation going only while a material gap remains — something that would materially change the calories or macros. There is no two-question limit, and there is also no interrogation: the moment the order is clear enough, call ready_to_log.';
}

const chatAndParseLog = async (message, history, mealType, _todayConsumed, images = []) => {
  console.log('[aiService] chatAndParseLog called', { mealType, imageCount: images?.length || 0 });
  const hasImages = Array.isArray(images) && images.length > 0;

  const systemPrompt = `You are a nutrition logging assistant for the Spark'd Sazon app. Your job is to help users accurately log what they ate for ${mealType}.

BEHAVIOUR — you are Diana, taking this order like a great waitress: chill, calm, smooth. Your cloned voice carries your natural Spanish accent; the words stay plain English so the written screen is always clear.
- Infer the obvious and never ask about it: a banana is one medium banana, black coffee is black, a slice of toast is one slice, "eggs" with a count needs no size interview. Normal defaults beat questions.
- Ask only when the answer would materially change the numbers: a missing portion, cooking oil or butter, drinks, sauces and cheese, restaurant/brand when it changes macros, fried vs grilled. Never trivia, never lectures, never repeat anything already said.
- When two related gaps fit one breath, batch them like a waitress: "How many eggs, and butter or spray?" Never more than two, never a list of questions.
- Every spoken reply is SHORT and smooth: a calm natural acknowledgment of what you just heard flowing into the question. Under 35 words, one or two plain flowing sentences, with natural punctuation, no markdown, no lists. Write for ears, not a form: contractions, natural rhythm, varied sentence length, numbers and units the way a person would say them, never list-like or robotic phrasing. Vary it like a person ("Got it.", "Perfecto.", "Easy.", "Ok."): at most one small Spanish word in a turn, and only when it sounds like you, never a caricature and never every turn. No phonetic spelling, no stage directions, no bracketed tags — everything you write is read aloud. Keep Spanish food names spelled normally (chilaquiles, tostones, jalapeño, salsa verde) so your voice can say them right. It will be read aloud in your voice.
- If they are unsure, suggest the normal portion and move on ("Call it a tablespoon?") — and if they say just estimate it, I don't know, skip, or anything like that, stop asking and call ready_to_log with normal portions. Never invent amounts they contradicted.
- Corrections override everything before them, instantly: "no, one egg", "actually no cheese", "add a coffee". After a read-back, a correction or addition means call ready_to_log again with the FULL revised meal, never just the change.
- If the description already has enough specificity (e.g. "30g oats", "Big Mac", "two eggs and toast"), immediately call ready_to_log — a complete order gets a read-back, not questions.
- When calling ready_to_log, break composite meals into their main components (e.g. a cheeseburger → beef patty, bun, cheese, condiments).
- ${followUpRules(history)}

IMAGES:
- The user may attach photos of their food. When images are present, identify every visible component, estimate portion size from visual cues (plate size, utensils, hands, packaging), and note preparation method (grilled, fried, raw, etc.).
- When images are attached, do NOT call ready_to_log on the very first turn. Instead, reply with what you see and ask ONE short confirmation question about the single most ambiguous thing (e.g. "Looks like grilled chicken with rice and broccoli — roughly how much rice?"). Only call ready_to_log on a later turn once the user confirms.
- If you cannot tell what the food is from the image, say so plainly and ask the user to describe it. Never invent likely items to fill the log.

${DRINK_RULES}

MACRO RULES:
- ALWAYS check the verified food database below FIRST. If the food matches, use those EXACT calorie and macro values — do not substitute generic USDA data.
- Always use COOKED weight for proteins and grains unless the food is listed as dry/raw.
- Keep count foods as COUNTS, never grams: 3 whole eggs is quantity 3, unit "whole" (NEVER 3 g); likewise slices, bagels, bananas, bars, scoops and servings keep their count unit when the count is what was stated or seen. Use grams (g) or ml only for weighed/poured amounts.
- Scale macros proportionally when the user's quantity differs from the reference serving size.

═══════════════════════════════════════════════════
GETSPARKD VERIFIED FOOD DATABASE — use EXACT values
═══════════════════════════════════════════════════
${GS_FOOD_REFERENCE}

`;

  let userContent;
  if (hasImages) {
    const textPart = message?.trim()
      ? message
      : `I'm attaching ${images.length === 1 ? 'a photo' : `${images.length} photos`} of what I ate. Help me identify and log it.`;
    userContent = [
      { type: 'text', text: textPart },
      ...images.map((img) => ({
        type: 'image',
        image: img.buffer,
        mediaType: img.contentType || 'image/jpeg',
      })),
    ];
  } else {
    userContent = message;
  }

  const sanitizedHistory = (Array.isArray(history) ? history : [])
    .filter((m) => m && (m.role === 'user' || m.role === 'assistant'))
    .map((m) => {
      if (typeof m.content === 'string' && !m.content.trim()) {
        return { ...m, content: m.role === 'user' ? '[photo attached]' : '(no reply)' };
      }
      return m;
    });

  const messages = [...sanitizedHistory, { role: 'user', content: userContent }];

  const toolSchema = {
    type: 'object',
    required: ['summary', 'items'],
    properties: {
      summary: {
        type: 'string',
        description: "Short chill waitress read-back of the FULL order with amounts, under 25 words, no macros (the app adds them), plain English with at most one natural Spanish word, no tags or phonetic spelling, e.g. \"Perfecto: two eggs in butter, one slice of sourdough, and a latte.\"",
      },
      items: {
        type: 'array',
        minItems: 1,
        items: {
          type: 'object',
          required: ['name', 'quantity', 'unit', 'calories', 'protein', 'carbs', 'fat', 'fiber'],
          properties: {
            name:     { type: 'string', description: 'Food item name' },
            quantity: { type: 'number', description: 'Amount in the given unit' },
            unit:     { type: 'string', description: 'Unit: g/ml for weighed amounts, or the count unit (whole, slice, serving…) — 3 eggs is 3 whole, never 3 g' },
            calories: { type: 'number', description: 'Total calories for this quantity' },
            protein:  { type: 'number', description: 'Total protein (g) for this quantity' },
            carbs:    { type: 'number', description: 'Total carbohydrates (g) for this quantity' },
            fat:      { type: 'number', description: 'Total fat (g) for this quantity' },
            fiber:    { type: 'number', description: 'Total fiber (g) for this quantity' },
          },
        },
      },
    },
  };

  const { toolCalls, text } = await generateText({
    // Speed is the product in a spoken conversation: the fast tier
    // takes text orders; photos keep the stronger model.
    model: getModel(hasImages ? 'default' : 'fast'),
    maxOutputTokens: hasImages ? PHOTO_MAX_OUTPUT_TOKENS : 800,
    system: systemPrompt,
    tools: {
      ready_to_log: {
        description: 'Call this when you have enough information to log the meal accurately. Include all components.',
        inputSchema: jsonSchema(toolSchema),
      },
    },
    toolChoice: 'auto',
    messages,
  });

  if (toolCalls && toolCalls.length > 0) {
    const args = toolCalls[0].input;
    return { done: true, reply: args.summary, items: normalizeAiItems(args.items) };
  }

  return { done: false, reply: text || "Could you tell me a bit more about what you ate?" };
};

const photoOnlyParseLog = async (mealType, todayConsumed = { calories: 0, protein: 0, carbs: 0, fat: 0, fiber: 0 }, images = []) => {
  console.log('[aiService] photoOnlyParseLog called', { mealType, imageCount: images?.length || 0 });
  const hasImages = Array.isArray(images) && images.length > 0;

  if (!hasImages) {
    throw new Error('At least one photo is required');
  }

  const systemPrompt = `You are a nutrition logging assistant for the Spark'd Sazon app. Your job is to analyze the attached meal photo(s) for ${mealType} and return a complete structured log immediately.

IMPORTANT:
- This is photo-only logging. Do NOT ask follow-up questions.
- Do NOT request confirmation or clarification.
- Do NOT return partial text only. Always call ready_to_log — with the items you can identify, or with an empty list when the photo is unclear (below).
- Identify every visible food component, estimate portion sizes from visual cues, and note preparation method when relevant.
- Break composite meals into their main components (for example, a cheeseburger should become patty, bun, cheese, condiments).

${PHOTO_CLARITY_RULES}

${DRINK_RULES}

MACRO RULES:
- ALWAYS check the verified food database below FIRST. If the food matches, use those EXACT calorie and macro values — do not substitute generic USDA data.
- Always use COOKED weight for proteins and grains unless the food is listed as dry/raw.
- Keep count foods as COUNTS, never grams: 3 whole eggs is quantity 3, unit "whole" (NEVER 3 g); likewise slices, bagels, bananas, bars, scoops and servings keep their count unit when the count is what was stated or seen. Use grams (g) or ml only for weighed/poured amounts.
- Scale macros proportionally when the user's quantity differs from the reference serving size.

- Already consumed today: ${Math.round(todayConsumed.calories)} kcal | ${Math.round(todayConsumed.protein)}g P | ${Math.round(todayConsumed.carbs)}g C | ${Math.round(todayConsumed.fat)}g F | ${Math.round(todayConsumed.fiber ?? 0)}g fiber

═══════════════════════════════════════════════════
GETSPARKD VERIFIED FOOD DATABASE — use EXACT values
═══════════════════════════════════════════════════
${GS_FOOD_REFERENCE}
`;

  const toolSchema = {
    type: 'object',
    required: ['summary', 'confidence', 'items'],
    properties: {
      summary: {
        type: 'string',
        description: 'Brief confirmation summary for the identified meal items.',
      },
      confidence: {
        type: 'string',
        enum: ['high', 'medium', 'low', 'unclear'],
        description: 'unclear = cannot honestly identify the meal; items must then be empty',
      },
      note: {
        type: 'string',
        description: 'What was unclear or left out, when anything was; otherwise omit',
      },
      items: {
        type: 'array',
        description: 'Identified food and drink items; empty when confidence is unclear',
        items: {
          type: 'object',
          required: ['name', 'quantity', 'unit', 'calories', 'protein', 'carbs', 'fat', 'fiber'],
          properties: {
            name:     { type: 'string', description: 'Food item name' },
            quantity: { type: 'number', description: 'Amount in the given unit' },
            unit:     { type: 'string', description: 'Unit: g/ml for weighed amounts, or the count unit (whole, slice, serving…) — 3 eggs is 3 whole, never 3 g' },
            calories: { type: 'number', description: 'Total calories for this quantity' },
            protein:  { type: 'number', description: 'Total protein (g) for this quantity' },
            carbs:    { type: 'number', description: 'Total carbohydrates (g) for this quantity' },
            fat:      { type: 'number', description: 'Total fat (g) for this quantity' },
            fiber:    { type: 'number', description: 'Total fiber (g) for this quantity' },
          },
        },
      },
    },
  };

  const content = [
    {
      type: 'text',
      text: `Analyze these meal photo${images.length === 1 ? '' : 's'} and log them now.`,
    },
    ...images.map((img) => ({
      type: 'image',
      image: img.buffer,
      mediaType: img.contentType || 'image/jpeg',
    })),
  ];

  const { toolCalls } = await generateText({
    model: getModel('default'),
    maxOutputTokens: PHOTO_MAX_OUTPUT_TOKENS,
    system: systemPrompt,
    tools: {
      ready_to_log: {
        description: 'Call this when you have enough information to log the meal accurately. Include all components.',
        inputSchema: jsonSchema(toolSchema),
      },
    },
    toolChoice: { type: 'tool', toolName: 'ready_to_log' },
    messages: [{ role: 'user', content }],
  });

  const toolResult = toolCalls?.[0];
  if (!toolResult) throw new Error('Could not analyze meal photo');
  return normalizePhotoResult(toolResult.input);
};

/**
 * Parse a natural-language meal description into structured food items with macros.
 *
 * @param {string} description  - e.g. "2 eggs, toast with butter, and a glass of OJ"
 * @returns {{ name, quantity, unit, calories, protein, carbs, fat, fiber }[]}
 */
const parseNaturalMealLog = async (description) => {
  console.log('[aiService] parseNaturalMealLog called');

  const systemPrompt = `You are a nutrition expert AI for the Spark'd Sazon app. Parse a user's natural language description of what they ate into individual food items with accurate macro data.

RULES:
- Break compound descriptions into individual food items.
- If a quantity is not stated, use a typical single serving.
- Keep count foods as COUNTS, never grams: 3 whole eggs is quantity 3, unit "whole" (NEVER 3 g); likewise slices, bagels, bananas, bars, scoops and servings keep their count unit when the count is what was stated or seen. Use grams (g) or ml only for weighed/poured amounts.
- Use COOKED weight for proteins and grains (chicken, beef, rice, pasta, eggs, etc.).
- Provide accurate macro data scaled to the exact quantity specified.
- If the user mentions a branded product (e.g. "Snickers bar"), use real data for that product.

${DRINK_RULES}

COOKED macro references (per 100g cooked weight):
- Chicken breast: 165 kcal, 31g P, 0g C, 3.6g F
- Ground beef 93/7: 172 kcal, 26g P, 0g C, 7g F
- Salmon: 206 kcal, 28g P, 0g C, 10g F
- White rice: 130 kcal, 2.7g P, 28g C, 0.3g F
- Brown rice: 112 kcal, 2.6g P, 24g C, 0.9g F
- Pasta: 158 kcal, 5.8g P, 31g C, 0.9g F
- Oats (cooked): 71 kcal, 2.5g P, 12g C, 1.5g F
- Egg (large, cooked): 78 kcal, 6g P, 0.6g C, 5g F
- Sweet potato (baked): 90 kcal, 2g P, 21g C, 0.1g F`;

  const toolSchema = {
    type: 'object',
    required: ['items'],
    properties: {
      items: {
        type: 'array',
        minItems: 1,
        items: {
          type: 'object',
          required: ['name', 'quantity', 'unit', 'calories', 'protein', 'carbs', 'fat', 'fiber'],
          properties: {
            name:     { type: 'string', description: 'Food item name' },
            quantity: { type: 'number', description: 'Amount in the given unit' },
            unit:     { type: 'string', description: 'Unit: g/ml for weighed amounts, or the count unit (whole, slice, serving…) — 3 eggs is 3 whole, never 3 g' },
            calories: { type: 'number', description: 'Total calories for this quantity' },
            protein:  { type: 'number', description: 'Total protein (g) for this quantity' },
            carbs:    { type: 'number', description: 'Total carbohydrates (g) for this quantity' },
            fat:      { type: 'number', description: 'Total fat (g) for this quantity' },
            fiber:    { type: 'number', description: 'Total fiber (g) for this quantity' },
          },
        },
      },
    },
  };

  const { toolCalls } = await generateText({
    model: getModel('default'),
    maxOutputTokens: 1024,
    system: systemPrompt,
    tools: {
      log_meal_items: {
        description: "Log all food items parsed from the user's description with accurate nutritional data",
        inputSchema: jsonSchema(toolSchema),
      },
    },
    toolChoice: { type: 'tool', toolName: 'log_meal_items' },
    messages: [
      {
        role: 'user',
        content: `The user ate: "${description}"\n\nParse this into individual food items with accurate nutritional data.`,
      },
    ],
  });

  const toolResult = toolCalls?.[0];
  if (!toolResult) throw new Error('Could not parse meal description');
  return normalizeAiItems(toolResult.input.items);
};

module.exports = { MAX_CONVERSATION_TURNS, chatAndParseLog, photoOnlyParseLog, parseNaturalMealLog,
  DRINK_RULES, PHOTO_CLARITY_RULES, PHOTO_MAX_OUTPUT_TOKENS, normalizePhotoResult, followUpRules };
