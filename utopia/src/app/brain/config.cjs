'use strict';

/**
 * Single configuration source of truth for the UOS Brain module.
 * All TTLs, token budgets, search limits, synonyms, event types,
 * sensitive categories, feature flags, and agent permissions live here.
 */

const DEFAULT_CONFIG = {
  ttl: {
    travel_booking: {
      daysAfterTouch: 21,
      daysAfterTravelDate: 1,
    },
    shopping: {
      daysAfterTouch: 7,
    },
    appointment: {
      untilAppointmentDate: true,
      fallbackDaysAfterTouch: 14,
    },
    generic: {
      daysAfterTouch: 14,
    },
    maxLifetimeDays: 60,
    tombstoneDays: 7,
    softCloseAskIntervalDays: 7,
  },

  budgets: {
    total: 1200,
    general: 400,
    workflows: 450,
    workflowItem: 150,
    searchCap: 600,
    maxWorkflows: 3,
  },

  search: {
    defaultK: 3,
    maxK: 5,
    ftsCandidates: 20,
    cacheTtlMs: 300000, // 5 minutes
    bm25: {
      k1: 1.2,
      b: 0.75,
    },
    rrfK: 60,
  },

  records: {
    maxTitleWords: 12,
    maxSummaryWords: 60,
    dedupWindowHours: 24,
  },

  janitor: {
    intervalMs: 3600000, // 1 hour
    maxSummaryTokens: 150,
  },

  synonyms: {
    flight: ['plane', 'ticket', 'airfare', 'airline', 'fly', 'flew', 'flying'],
    plane: ['flight', 'ticket', 'airfare', 'airline'],
    ticket: ['flight', 'booking', 'reservation', 'pass', 'airfare'],
    airfare: ['flight', 'plane', 'ticket', 'airline'],
    trip: ['travel', 'vacation', 'journey', 'holiday', 'getaway', 'visit'],
    travel: ['trip', 'vacation', 'journey', 'holiday', 'flight'],
    vacation: ['trip', 'travel', 'holiday', 'journey'],
    journey: ['trip', 'travel', 'vacation'],
    hotel: ['stay', 'accommodation', 'lodging', 'resort', 'airbnb', 'motel'],
    stay: ['hotel', 'accommodation', 'lodging'],
    accommodation: ['hotel', 'stay', 'lodging'],
    doctor: ['medical', 'appointment', 'clinic', 'checkup', 'physician', 'dentist', 'hospital'],
    medical: ['doctor', 'appointment', 'clinic', 'checkup', 'health'],
    appointment: ['doctor', 'medical', 'visit', 'booking', 'meeting', 'session'],
    buy: ['purchase', 'order', 'bought', 'ordered', 'shop', 'shopping', 'acquire'],
    purchase: ['buy', 'order', 'bought', 'ordered', 'shopping'],
    order: ['buy', 'purchase', 'bought', 'ordered'],
    bought: ['buy', 'purchase', 'order', 'ordered'],
    book: ['booked', 'booking', 'reserve', 'reserved', 'reservation'],
    booked: ['book', 'booking', 'reserve', 'reserved', 'reservation'],
    car: ['vehicle', 'auto', 'automobile', 'rental'],
    home: ['house', 'apartment', 'flat', 'rent', 'mortgage'],
    house: ['home', 'apartment', 'flat', 'property'],
    work: ['job', 'career', 'office', 'interview', 'promotion'],
    job: ['work', 'career', 'interview', 'role'],
    dinner: ['restaurant', 'meal', 'lunch', 'food', 'eat', 'ate'],
    restaurant: ['dinner', 'meal', 'lunch', 'food', 'cafe'],
    call: ['phone', 'email', 'message', 'chat', 'meeting', 'spoke', 'talked'],
    email: ['message', 'mail', 'communication', 'sent'],
  },

  eventTypes: [
    'purchase',
    'trip',
    'booking',
    'appointment',
    'decision',
    'milestone',
    'communication',
    'other',
  ],

  workflowTypes: [
    'travel_booking',
    'shopping',
    'appointment',
    'generic',
  ],

  workflowStatuses: [
    'active',
    'waiting_on_user',
    'completed',
    'abandoned',
    'expired',
  ],

  seedIdentityKeys: [
    'name',
    'preferred_name',
    'full_name',
    'birth_date',
    'age',
    'timezone',
    'locale',
    'language',
    'home_city',
    'location',
    'country',
    'currency',
    'occupation',
    'about_user',
    'pronouns',
    'email',
  ],

  sensitiveCategories: {
    health: [
      'health',
      'medical',
      'diagnosis',
      'disease',
      'illness',
      'condition',
      'medication',
      'prescription',
      'allergy',
      'allergies',
      'blood_type',
      'blood pressure',
      'diabetes',
      'cancer',
      'depression',
      'anxiety',
      'therapy',
      'therapist',
      'psychiatrist',
      'surgery',
      'hospitalization',
      'disability',
      'chronic',
      'symptom',
      'vaccine',
      'pregnant',
      'pregnancy',
    ],
    religion: [
      'religion',
      'religious',
      'faith',
      'denomination',
      'church',
      'mosque',
      'synagogue',
      'temple',
      'christian',
      'catholic',
      'protestant',
      'muslim',
      'islam',
      'jewish',
      'judaism',
      'hindu',
      'buddhist',
      'atheist',
      'agnostic',
      'sect',
      'worship',
    ],
    politics: [
      'politics',
      'political',
      'political_party',
      'party_affiliation',
      'voted',
      'voting',
      'election',
      'democrat',
      'democratic',
      'republican',
      'conservative',
      'liberal',
      'socialist',
      'libertarian',
      'ideology',
      'candidate',
      'ballot',
    ],
  },

  features: {
    semanticSearch: false,
  },

  permissions: {
    // Restricted tools that only designated agents may invoke
    restrictedTools: ['delete_fact', 'amend_record'],

    // Per-agent allowed tool sets ('*' = all tools)
    agents: {
      admin: ['*'],
      coordinator: ['*'],
      memory_manager: ['*'],
      assistant: [
        'get_general_memory',
        'set_fact',
        'list_fact_history',
        'create_workflow',
        'get_active_workflows',
        'get_workflow',
        'update_workflow',
        'complete_workflow',
        'abandon_workflow',
        'add_record',
        'search_records',
        'get_record',
        'build_brain_context',
      ],
      planner: [
        'get_general_memory',
        'set_fact',
        'list_fact_history',
        'create_workflow',
        'get_active_workflows',
        'get_workflow',
        'update_workflow',
        'complete_workflow',
        'abandon_workflow',
        'add_record',
        'search_records',
        'get_record',
        'build_brain_context',
      ],
      researcher: [
        'get_general_memory',
        'list_fact_history',
        'get_active_workflows',
        'get_workflow',
        'search_records',
        'get_record',
        'build_brain_context',
      ],
      readonly: [
        'get_general_memory',
        'list_fact_history',
        'get_active_workflows',
        'get_workflow',
        'search_records',
        'get_record',
        'build_brain_context',
      ],
      desktop_agent: [
        'get_general_memory',
        'set_fact',
        'list_fact_history',
        'create_workflow',
        'get_active_workflows',
        'get_workflow',
        'update_workflow',
        'complete_workflow',
        'abandon_workflow',
        'add_record',
        'search_records',
        'get_record',
        'build_brain_context',
      ],
      operator: [
        'get_general_memory',
        'set_fact',
        'list_fact_history',
        'create_workflow',
        'get_active_workflows',
        'get_workflow',
        'update_workflow',
        'complete_workflow',
        'abandon_workflow',
        'add_record',
        'search_records',
        'get_record',
        'build_brain_context',
      ],
      writer: [],
      background_review: [
        'get_general_memory',
        'list_fact_history',
        'get_active_workflows',
        'get_workflow',
        'search_records',
        'get_record',
        'build_brain_context',
      ],
      research: [
        'get_general_memory',
        'list_fact_history',
        'get_active_workflows',
        'get_workflow',
        'search_records',
        'get_record',
        'build_brain_context',
      ],
      restricted: [
        'get_general_memory',
        'get_active_workflows',
        'get_workflow',
        'search_records',
        'get_record',
        'build_brain_context',
      ],
    },

    // Default policy when an unknown agent name is supplied (fail-closed)
    defaultPolicy: 'readonly',
  },
};

function isPlainObject(val) {
  return val !== null && typeof val === 'object' && !Array.isArray(val);
}

function deepMerge(target, source) {
  const out = { ...target };
  if (!isPlainObject(source)) return out;
  for (const key of Object.keys(source)) {
    const srcVal = source[key];
    if (srcVal === undefined) continue;
    if (isPlainObject(srcVal) && isPlainObject(target[key])) {
      out[key] = deepMerge(target[key], srcVal);
    } else if (Array.isArray(srcVal)) {
      out[key] = srcVal.slice();
    } else {
      out[key] = srcVal;
    }
  }
  return out;
}

/**
 * Create a merged Brain configuration with optional overrides.
 * @param {object} [overrides]
 * @returns {object}
 */
function createConfig(overrides) {
  if (!overrides) return deepMerge(DEFAULT_CONFIG, {});
  return deepMerge(DEFAULT_CONFIG, overrides);
}

/**
 * Check whether an agent is permitted to call a specific Brain tool.
 * @param {string} agentName
 * @param {string} toolName
 * @param {object} [config]
 * @returns {boolean}
 */
function isToolAllowed(agentName, toolName, config = DEFAULT_CONFIG) {
  const perms = (config && config.permissions) || DEFAULT_CONFIG.permissions;
  const agentsMap = perms.agents || {};
  const normalizedAgent = typeof agentName === 'string' && agentName.trim()
    ? agentName.trim()
    : (perms.defaultPolicy || 'readonly');

  let allowed = agentsMap[normalizedAgent];
  if (!allowed) {
    allowed = agentsMap[perms.defaultPolicy || 'readonly'] || [];
  }
  if (allowed.includes('*')) return true;
  return allowed.includes(toolName);
}

module.exports = {
  DEFAULT_CONFIG,
  createConfig,
  isToolAllowed,
  // Direct re-exports for convenient destructuring
  ttl: DEFAULT_CONFIG.ttl,
  budgets: DEFAULT_CONFIG.budgets,
  search: DEFAULT_CONFIG.search,
  records: DEFAULT_CONFIG.records,
  janitor: DEFAULT_CONFIG.janitor,
  synonyms: DEFAULT_CONFIG.synonyms,
  eventTypes: DEFAULT_CONFIG.eventTypes,
  workflowTypes: DEFAULT_CONFIG.workflowTypes,
  workflowStatuses: DEFAULT_CONFIG.workflowStatuses,
  seedIdentityKeys: DEFAULT_CONFIG.seedIdentityKeys,
  sensitiveCategories: DEFAULT_CONFIG.sensitiveCategories,
  features: DEFAULT_CONFIG.features,
  permissions: DEFAULT_CONFIG.permissions,
};
