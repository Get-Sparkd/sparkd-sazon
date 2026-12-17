/**
 * Seed: GetSparkd Proprietary Food Database
 * ──────────────────────────────────────────
 * Upserts all co-founder-verified foods into MongoDB.
 * Safe to re-run — existing records are updated, not duplicated.
 *
 * Usage:
 *   node backend/src/seeds/seedGetSparkdFoods.js
 */

require('../config/loadEnv');
const mongoose = require('mongoose');
const GetSparkdFood = require('../models/GetSparkdFood');
const { GETSPARKD_FOODS } = require('../data/getsparkdFoods');

async function seed() {
  const uri = process.env.MONGODB_URI;
  if (!uri) {
    console.error('❌  MONGODB_URI is not set in your .env file');
    process.exit(1);
  }

  await mongoose.connect(uri);
  console.log('✅  Connected to MongoDB');

  let upserted = 0;
  let failed = 0;

  for (const food of GETSPARKD_FOODS) {
    try {
      await GetSparkdFood.findOneAndUpdate(
        { gsId: food.id },
        {
          $set: {
            gsId:        food.id,
            name:        food.name,
            brand:       food.brand || 'GetSparkd',
            aliases:     food.aliases || [],
            calories:    food.calories,
            protein:     food.protein,
            carbs:       food.carbs,
            fat:         food.fat,
            fiber:       food.fiber  ?? 0,
            sugar:       food.sugar  ?? 0,
            sodium:      food.sodium ?? 0,
            ...(food.barcode ? { barcode: food.barcode } : {}),
            ...(Array.isArray(food.barcodeIdentifiers) && food.barcodeIdentifiers.length
              ? { barcodeIdentifiers: food.barcodeIdentifiers }
              : {}),
            servingSize: food.servingSize,
            servingUnit: food.servingUnit,
            servingNote: food.servingNote || '',
            source:      'getsparkd',
            isActive:    true,
          },
        },
        { upsert: true, new: true }
      );
      upserted++;
      console.log(`  ✔  ${food.name} (${food.id})`);
    } catch (err) {
      failed++;
      console.error(`  ✘  Failed to upsert "${food.name}": ${err.message}`);
    }
  }

  const total = await GetSparkdFood.countDocuments();
  console.log(`\n📊  Summary`);
  console.log(`   Upserted : ${upserted}`);
  console.log(`   Failed   : ${failed}`);
  console.log(`   Total in DB: ${total}`);

  await mongoose.disconnect();
  console.log('\n✅  Done — GetSparkd food database is ready');
}

seed().catch((err) => {
  console.error('Seed failed:', err);
  process.exit(1);
});
