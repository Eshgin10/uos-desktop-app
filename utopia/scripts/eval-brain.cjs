'use strict';

/**
 * UOS Brain Retrieval Evaluation Script
 *
 * Seeds a realistic multi-year personal history (30+ records including distractors
 * and an amended record), runs 20 realistic "remember when..." questions, and
 * reports Precision@3, Hit Rate (@3), Top-1 Accuracy, Average Tokens per Search,
 * Max Tokens per Search, and Average Latency.
 *
 * Usage: node scripts/eval-brain.cjs
 */

const { performance } = require('node:perf_hooks');
const { createBrain } = require('../src/app/brain/index.cjs');

const NOW = '2026-10-15T12:00:00.000Z';
const TIMEZONE = 'UTC';
const USER_ID = 'eval-user-1';

function buildSeedRecords(brain) {
  const ids = {};

  const add = (key, input) => {
    const rec = brain.addRecord(USER_ID, input, { now: NOW, timezone: TIMEZONE });
    ids[key] = rec.record_id;
    return rec;
  };

  // --- Core target records (20+ realistic life events) ---
  add('london_summer', {
    event_type: 'trip',
    title: 'Summer trip to London',
    summary: 'Visited London for five days, stayed in Shoreditch and toured the British Museum.',
    occurred_at: '2026-07-18',
    entities: ['London', 'British Museum', 'Shoreditch'],
    tags: ['travel', 'summer', 'museum'],
    importance: 0.85,
  });

  add('ny_flight_dec', {
    event_type: 'booking',
    title: 'Booked flight London to New York',
    summary: 'Booked British Airways BA117 from London to New York for annual AI conference.',
    occurred_at: '2025-12-12',
    entities: ['London', 'New York', 'British Airways'],
    tags: ['flight', 'conference', 'travel'],
    importance: 0.9,
  });

  add('tokyo_sushi', {
    event_type: 'trip',
    title: 'Dinner at Sushi Dai in Tokyo',
    summary: 'Ate omakase sushi at Sushi Dai near Toyosu Market during the Tokyo autumn trip.',
    occurred_at: '2025-11-04',
    entities: ['Tokyo', 'Sushi Dai', 'Toyosu Market'],
    tags: ['dinner', 'restaurant', 'japan'],
    importance: 0.75,
  });

  add('dentist_patel', {
    event_type: 'appointment',
    title: 'Dental checkup with Dr. Patel',
    summary: 'Routine dental cleaning and X-ray with Dr. Patel at Clerkenwell Dental Clinic.',
    occurred_at: '2026-09-10',
    entities: ['Dr. Patel', 'Clerkenwell Dental Clinic'],
    tags: ['dentist', 'checkup', 'medical'],
    importance: 0.7,
  });

  add('macbook_purchase', {
    event_type: 'purchase',
    title: 'Purchased MacBook Pro M4',
    summary: 'Bought a 16-inch MacBook Pro M4 with 48GB RAM at the Apple Store Regent Street.',
    occurred_at: '2026-03-22',
    entities: ['MacBook Pro', 'Apple Store'],
    tags: ['laptop', 'hardware', 'purchase'],
    importance: 0.85,
  });

  add('paris_hotel', {
    event_type: 'booking',
    title: 'Stayed at Hotel Lutetia in Paris',
    summary: 'Booked three nights at Hotel Lutetia on the Left Bank in Paris for anniversary.',
    occurred_at: '2026-05-14',
    entities: ['Paris', 'Hotel Lutetia'],
    tags: ['hotel', 'anniversary', 'stay'],
    importance: 0.85,
  });

  add('kyoto_2024', {
    event_type: 'trip',
    title: 'Spring cherry blossom trip to Kyoto',
    summary: 'Walked the Philosopher Path and visited Fushimi Inari shrine in Kyoto.',
    occurred_at: '2024-04-06',
    entities: ['Kyoto', 'Fushimi Inari'],
    tags: ['travel', 'japan', 'spring'],
    importance: 0.85,
  });

  add('sony_headphones', {
    event_type: 'purchase',
    title: 'Ordered Sony WH-1000XM5 headphones',
    summary: 'Purchased Sony WH-1000XM5 wireless noise-cancelling headphones for commuting.',
    occurred_at: '2026-02-11',
    entities: ['Sony WH-1000XM5', 'Sony'],
    tags: ['audio', 'headphones', 'purchase'],
    importance: 0.65,
  });

  add('car_rental_iceland', {
    event_type: 'booking',
    title: 'Rented 4x4 SUV in Reykjavik Iceland',
    summary: 'Reserved a Toyota Land Cruiser from Blue Car Rental to drive the Iceland Ring Road.',
    occurred_at: '2025-08-03',
    entities: ['Reykjavik', 'Iceland', 'Blue Car Rental', 'Toyota Land Cruiser'],
    tags: ['car', 'rental', 'roadtrip'],
    importance: 0.8,
  });

  add('promotion_milestone', {
    event_type: 'milestone',
    title: 'Promoted to Principal Systems Engineer',
    summary: 'Received promotion to Principal Systems Engineer leading the local AI runtime team.',
    occurred_at: '2026-01-15',
    entities: ['Principal Systems Engineer'],
    tags: ['career', 'promotion', 'work'],
    importance: 0.95,
  });

  add('marathon_berlin', {
    event_type: 'milestone',
    title: 'Finished Berlin Marathon in 3h42m',
    summary: 'Completed the Berlin Marathon with a personal best time of 3 hours 42 minutes.',
    occurred_at: '2025-09-28',
    entities: ['Berlin', 'Berlin Marathon'],
    tags: ['running', 'fitness', 'race'],
    importance: 0.9,
  });

  add('mortgage_decision', {
    event_type: 'decision',
    title: 'Switched home mortgage to 5-year fixed',
    summary: 'Decided to lock a 5-year fixed mortgage rate at 4.1% with Nationwide.',
    occurred_at: '2026-04-19',
    entities: ['Nationwide'],
    tags: ['finance', 'mortgage', 'house'],
    importance: 0.85,
  });

  add('email_sarah_contract', {
    event_type: 'communication',
    title: 'Emailed Sarah Chen about consulting contract',
    summary: 'Sent signed consulting agreement and SOW to Sarah Chen for Q3 advisory project.',
    occurred_at: '2026-06-25',
    entities: ['Sarah Chen'],
    tags: ['email', 'contract', 'consulting'],
    importance: 0.7,
  });

  add('espresso_machine', {
    event_type: 'purchase',
    title: 'Bought Breville Barista Express espresso machine',
    summary: 'Ordered a Breville Barista Express coffee machine and burr grinder for the kitchen.',
    occurred_at: '2025-10-12',
    entities: ['Breville Barista Express', 'Breville'],
    tags: ['coffee', 'kitchen', 'purchase'],
    importance: 0.6,
  });

  add('eye_exam_optician', {
    event_type: 'appointment',
    title: 'Annual eye exam at Vision Express',
    summary: 'Updated glasses prescription during annual optician checkup at Vision Express.',
    occurred_at: '2026-08-20',
    entities: ['Vision Express'],
    tags: ['optician', 'glasses', 'medical'],
    importance: 0.6,
  });

  add('rome_colosseum', {
    event_type: 'trip',
    title: 'Weekend getaway to Rome',
    summary: 'Toured the Colosseum, Roman Forum, and Trastevere during a long weekend in Rome.',
    occurred_at: '2026-03-07',
    entities: ['Rome', 'Colosseum', 'Trastevere'],
    tags: ['italy', 'travel', 'weekend'],
    importance: 0.8,
  });

  add('bike_purchase', {
    event_type: 'purchase',
    title: 'Bought Canyon Grail gravel bicycle',
    summary: 'Purchased a Canyon Grail carbon gravel bike for weekend trail rides in Surrey.',
    occurred_at: '2026-05-02',
    entities: ['Canyon Grail', 'Surrey'],
    tags: ['cycling', 'bike', 'purchase'],
    importance: 0.75,
  });

  add('guitar_lessons_decision', {
    event_type: 'decision',
    title: 'Decided to start acoustic guitar lessons',
    summary: 'Signed up for weekly acoustic guitar lessons with instructor Liam at Camden Music.',
    occurred_at: '2026-09-05',
    entities: ['Liam', 'Camden Music'],
    tags: ['music', 'guitar', 'hobby'],
    importance: 0.6,
  });

  add('zurich_conference_orig', {
    event_type: 'trip',
    title: 'Attended Distributed Systems Summit in Zurich',
    summary: 'Spoke on SQLite storage engines at the Distributed Systems Summit in Zurich.',
    occurred_at: '2026-06-10',
    entities: ['Zurich', 'Distributed Systems Summit'],
    tags: ['conference', 'talk', 'switzerland'],
    importance: 0.85,
  });

  // Amend the Zurich record to verify eval retrieves the latest superseding version
  const zurichAmended = brain.amendRecord(USER_ID, {
    record_id: ids.zurich_conference_orig,
    patch: {
      title: 'Keynote at Distributed Systems Summit in Zurich',
      summary: 'Delivered keynote on local-first SQLite memory engines at the Distributed Systems Summit in Zurich.',
    },
    reason: 'Clarified keynote status',
  }, { now: NOW, timezone: TIMEZONE });
  ids.zurich_conference = zurichAmended.record_id;

  add('call_accountant_tax', {
    event_type: 'communication',
    title: 'Spoke with accountant David Miller about taxes',
    summary: 'Reviewed self-assessment tax filing and pension contributions with David Miller.',
    occurred_at: '2026-01-28',
    entities: ['David Miller'],
    tags: ['tax', 'finance', 'call'],
    importance: 0.75,
  });

  // --- Distractor records to test precision ---
  const distractors = [
    { event_type: 'purchase', title: 'Bought USB-C hub on Amazon', summary: 'Ordered an Anker 7-in-1 USB-C hub for desk setup.', occurred_at: '2026-04-04', entities: ['Anker', 'Amazon'], tags: ['accessories'] },
    { event_type: 'purchase', title: 'Ordered running shoes from Nike', summary: 'Bought Nike Pegasus 41 trail running shoes.', occurred_at: '2025-09-01', entities: ['Nike'], tags: ['running', 'shoes'] },
    { event_type: 'communication', title: 'Emailed landlord about boiler service', summary: 'Scheduled annual gas safety and boiler inspection with landlord.', occurred_at: '2026-02-18', entities: ['Landlord'], tags: ['home'] },
    { event_type: 'other', title: 'Renewed gym membership', summary: 'Extended PureGym annual membership for another 12 months.', occurred_at: '2026-01-05', entities: ['PureGym'], tags: ['fitness'] },
    { event_type: 'booking', title: 'Booked train to Edinburgh', summary: 'Reserved LNER train tickets from King Cross to Edinburgh Waverley.', occurred_at: '2025-07-12', entities: ['Edinburgh', 'LNER'], tags: ['train', 'travel'] },
    { event_type: 'decision', title: 'Switched mobile carrier to EE', summary: 'Ported mobile phone number from O2 to EE for better 5G coverage.', occurred_at: '2025-06-14', entities: ['EE', 'O2'], tags: ['telecom'] },
    { event_type: 'appointment', title: 'Car MOT inspection at Kwik Fit', summary: 'Passed annual MOT inspection with new front brake pads.', occurred_at: '2026-03-29', entities: ['Kwik Fit'], tags: ['car', 'maintenance'] },
    { event_type: 'purchase', title: 'Bought birthday gift for mom', summary: 'Ordered cashmere scarf from John Lewis for mom birthday.', occurred_at: '2026-05-21', entities: ['John Lewis'], tags: ['gift'] },
    { event_type: 'communication', title: 'Called plumber about kitchen tap', summary: 'Arranged kitchen sink mixer tap replacement with local plumber.', occurred_at: '2026-07-02', entities: ['Plumber'], tags: ['home'] },
    { event_type: 'other', title: 'Donated old monitors to school', summary: 'Dropped off two 24-inch Dell monitors at the local community school.', occurred_at: '2026-08-08', entities: ['Dell'], tags: ['charity'] },
  ];

  for (let i = 0; i < distractors.length; i++) {
    add(`distractor_${i}`, distractors[i]);
  }

  return ids;
}

function buildEvalCases(ids) {
  return [
    { q: 'Remember when I went to London last summer?', expected: [ids.london_summer] },
    { q: 'Remember my plane ticket to New York in December?', expected: [ids.ny_flight_dec] },
    { q: 'Remember that sushi restaurant in Tokyo?', expected: [ids.tokyo_sushi] },
    { q: 'When did I last see Dr. Patel the dentist?', expected: [ids.dentist_patel] },
    { q: 'Remember when I bought my MacBook Pro?', expected: [ids.macbook_purchase] },
    { q: 'Where did I stay in Paris for our anniversary?', expected: [ids.paris_hotel] },
    { q: 'Remember my trip to Kyoto two years ago?', expected: [ids.kyoto_2024] },
    { q: 'What Sony headphones did I buy earlier this year?', expected: [ids.sony_headphones] },
    { q: 'Remember the car rental in Iceland?', expected: [ids.car_rental_iceland] },
    { q: 'When did I get promoted to Principal Systems Engineer?', expected: [ids.promotion_milestone] },
    { q: 'Remember what time I ran the Berlin Marathon?', expected: [ids.marathon_berlin] },
    { q: 'What did I decide about my Nationwide mortgage?', expected: [ids.mortgage_decision] },
    { q: 'Remember when I emailed Sarah Chen about the consulting contract?', expected: [ids.email_sarah_contract] },
    { q: 'What espresso machine did I buy for the kitchen?', expected: [ids.espresso_machine] },
    { q: 'When did I have my eye exam at Vision Express?', expected: [ids.eye_exam_optician] },
    { q: 'Remember my weekend trip to Rome and the Colosseum?', expected: [ids.rome_colosseum] },
    { q: 'Remember the gravel bike I bought for Surrey trails?', expected: [ids.bike_purchase] },
    { q: 'Remember when I started acoustic guitar lessons last month?', expected: [ids.guitar_lessons_decision] },
    { q: 'Remember my talk at the Distributed Systems Summit in Zurich?', expected: [ids.zurich_conference] },
    { q: 'When did I speak with my accountant David Miller about taxes?', expected: [ids.call_accountant_tax] },
  ];
}

function runEval() {
  const brain = createBrain();
  try {
    const ids = buildSeedRecords(brain);
    const cases = buildEvalCases(ids);

    let hitsAt3 = 0;
    let top1Hits = 0;
    let precisionSum = 0;
    let totalTokens = 0;
    let maxTokens = 0;
    let totalLatencyMs = 0;

    console.log('=== UOS Brain Retrieval Eval (20 Questions) ===\n');

    for (let i = 0; i < cases.length; i++) {
      const c = cases[i];
      const expectedSet = new Set(c.expected);

      const t0 = performance.now();
      const res = brain.searchRecords(USER_ID, { query: c.q, limit: 3 }, { now: NOW, timezone: TIMEZONE });
      const latencyMs = performance.now() - t0;

      const returnedIds = res.results.map((r) => r.record_id);
      const relevantReturned = returnedIds.filter((id) => expectedSet.has(id)).length;
      const denom = Math.max(1, Math.min(3, returnedIds.length || 3));
      const pAt3 = relevantReturned / denom;
      const hit = relevantReturned > 0;
      const top1 = returnedIds.length > 0 && expectedSet.has(returnedIds[0]);

      if (hit) hitsAt3 += 1;
      if (top1) top1Hits += 1;
      precisionSum += pAt3;
      totalTokens += res.tokens_returned;
      if (res.tokens_returned > maxTokens) maxTokens = res.tokens_returned;
      totalLatencyMs += latencyMs;

      const mark = top1 ? 'PASS(top1)' : (hit ? 'PASS(@3)  ' : 'MISS      ');
      console.log(
        `${String(i + 1).padStart(2, '0')}. [${mark}] status=${res.status.padEnd(9)} results=${returnedIds.length} tokens=${String(res.tokens_returned).padStart(3)} latency=${latencyMs.toFixed(2)}ms | "${c.q}"`
      );
    }

    const n = cases.length;
    const hitRate = hitsAt3 / n;
    const top1Acc = top1Hits / n;
    const avgPrecisionAt3 = precisionSum / n;
    const avgTokens = totalTokens / n;
    const avgLatency = totalLatencyMs / n;

    console.log('\n=== Summary ===');
    console.log(`Questions:              ${n}`);
    console.log(`Hit Rate (@3):          ${(hitRate * 100).toFixed(1)}% (${hitsAt3}/${n})`);
    console.log(`Top-1 Accuracy:         ${(top1Acc * 100).toFixed(1)}% (${top1Hits}/${n})`);
    console.log(`Precision@3:            ${(avgPrecisionAt3 * 100).toFixed(1)}%`);
    console.log(`Avg Tokens / Search:    ${avgTokens.toFixed(1)} (hard cap: 600)`);
    console.log(`Max Tokens / Search:    ${maxTokens} (hard cap: 600)`);
    console.log(`Avg Latency / Search:   ${avgLatency.toFixed(2)}ms`);

    if (maxTokens > 600) {
      console.error(`FAIL: max tokens (${maxTokens}) exceeded 600-token hard cap.`);
      process.exitCode = 1;
    }
    if (hitRate < 0.9) {
      console.error(`FAIL: hit rate (${(hitRate * 100).toFixed(1)}%) below 90% threshold.`);
      process.exitCode = 1;
    }
  } finally {
    brain.close();
  }
}

runEval();
