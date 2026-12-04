'use strict';

const { DEFAULT_CONFIG, isToolAllowed } = require('./config.cjs');
const { wrapUntrustedMemoryData } = require('./context-builder.cjs');

/**
 * All 15 UOS Brain agent tool definitions with strict JSON Schemas and
 * explicit WHEN / WHEN-NOT-TO usage guidance.
 */
const BRAIN_TOOL_DEFINITIONS = [
  {
    name: 'get_general_memory',
    description:
      'Read the compact General Memory block (stable user identity/preferences, <= 400 tokens, with age derived from birth_date). ' +
      'WHEN TO USE: When you need the user profile outside of build_brain_context or want to inspect stored facts. ' +
      'WHEN NOT TO USE: Do not call if build_brain_context was already injected for this turn, or to look up past events (use search_records).',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        maxTokens: { type: 'integer', minimum: 1, maximum: 1200, description: 'Optional token cap (default 400).' },
      },
    },
  },
  {
    name: 'set_fact',
    description:
      'Store or update a stable General Memory fact (e.g. name, home_city, timezone, birth_date, dietary_preference). ' +
      'WHEN TO USE: Only when the user shares a durable preference or identity fact likely to matter in future sessions. ' +
      'WHEN NOT TO USE: Never store transient tasks (use create_workflow), past events (use add_record), raw "age" (store birth_date instead), or health/religion/politics unless explicit=true.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['key', 'value'],
      properties: {
        key: { type: 'string', minLength: 1, maxLength: 120, description: 'Normalized snake_case fact key.' },
        value: { type: 'string', minLength: 1, maxLength: 1000, description: 'Compact fact value.' },
        confidence: { type: 'number', minimum: 0, maximum: 1, description: 'Confidence score 0..1 (default 1.0).' },
        source: { type: 'string', minLength: 1, maxLength: 120, description: 'Origin of the fact (e.g. user, agent).' },
        explicit: { type: 'boolean', description: 'True if user explicitly stated or confirmed this fact.' },
        confirmOverwrite: { type: 'boolean', description: 'True only after user confirms overwriting a conflicting fact.' },
        idempotency_key: { type: 'string', minLength: 1, maxLength: 200 },
      },
    },
  },
  {
    name: 'delete_fact',
    description:
      'Hard-delete a General Memory fact by key. RESTRICTED: only designated agents (admin, coordinator, memory_manager) may call this. ' +
      'WHEN TO USE: When the user explicitly asks to remove a stored profile fact. ' +
      'WHEN NOT TO USE: Do not delete facts speculatively or when updating a value (use set_fact).',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['key'],
      properties: {
        key: { type: 'string', minLength: 1, maxLength: 120, description: 'Exact key to delete.' },
      },
    },
  },
  {
    name: 'list_fact_history',
    description:
      'List historical changes to General Memory facts (old_value -> new_value). ' +
      'WHEN TO USE: When auditing why a preference changed or resolving a conflict. ' +
      'WHEN NOT TO USE: Do not call for normal replies or to search past life events (use search_records).',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        key: { type: 'string', minLength: 1, maxLength: 120, description: 'Optional fact key filter.' },
        limit: { type: 'integer', minimum: 1, maximum: 200, description: 'Max history entries (default 50).' },
      },
    },
  },
  {
    name: 'create_workflow',
    description:
      'Create a temporary active Workflow (Layer B) for an ongoing multi-step task (travel_booking, shopping, appointment, generic), or automatically update an existing matching workflow instead of duplicating. ' +
      'WHEN TO USE: When starting a task that may span turns or days (e.g., comparing flights, shopping, scheduling). ' +
      'WHEN NOT TO USE: Do not use for already-completed events (use add_record) or permanent user traits (use set_fact).',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['type', 'title'],
      properties: {
        type: { type: 'string', enum: DEFAULT_CONFIG.workflowTypes, description: 'Workflow category controlling TTL.' },
        title: { type: 'string', minLength: 1, maxLength: 200, description: 'Short descriptive workflow title.' },
        state: { type: 'object', description: 'Structured scratchpad state (options, dates, budget, etc.).' },
        summary: { type: 'string', maxLength: 600, description: 'Compact summary (<= 150 tokens).' },
        ttl_policy: { type: 'string', enum: DEFAULT_CONFIG.workflowTypes, description: 'Optional TTL policy override.' },
        idempotency_key: { type: 'string', minLength: 1, maxLength: 200 },
      },
    },
  },
  {
    name: 'get_active_workflows',
    description:
      'Return compact summaries (no full state) of up to 3 relevant active/waiting workflows (<= 450 tokens total). ' +
      'WHEN TO USE: To check if there is an existing ongoing task relevant to the user message. ' +
      'WHEN NOT TO USE: Do not call if build_brain_context already supplied active workflows and no new hint is needed.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        relevance_hint: { type: 'string', maxLength: 500, description: 'Current user message or topic to rank relevance.' },
        maxItems: { type: 'integer', minimum: 1, maximum: 3, description: 'Max workflows to return (1..3).' },
        maxTokens: { type: 'integer', minimum: 50, maximum: 450, description: 'Token cap (default 450).' },
      },
    },
  },
  {
    name: 'get_workflow',
    description:
      'Fetch the full structured state of a specific active workflow by workflow_id, optionally touching/extending its TTL. ' +
      'WHEN TO USE: When resuming a specific workflow shown in active workflow summaries. ' +
      'WHEN NOT TO USE: Do not fetch every workflow speculatively; only fetch the specific workflow_id needed now.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['workflow_id'],
      properties: {
        workflow_id: { type: 'string', minLength: 1, maxLength: 64 },
        touch: { type: 'boolean', description: 'If true, extends workflow TTL per policy (default true).' },
      },
    },
  },
  {
    name: 'update_workflow',
    description:
      'Update an active workflow state, summary, title, or status (including waiting_on_user with 1-ask/week soft-close guard). ' +
      'WHEN TO USE: Whenever progress is made on an ongoing workflow (new options, narrowed dates, user feedback). ' +
      'WHEN NOT TO USE: Do not use to finish or cancel a workflow (use complete_workflow or abandon_workflow).',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['workflow_id'],
      properties: {
        workflow_id: { type: 'string', minLength: 1, maxLength: 64 },
        title: { type: 'string', minLength: 1, maxLength: 200 },
        state: { type: 'object', description: 'Full replacement state object.' },
        summary: { type: 'string', maxLength: 600 },
        status: { type: 'string', enum: ['active', 'waiting_on_user'] },
        idempotency_key: { type: 'string', minLength: 1, maxLength: 200 },
      },
    },
  },
  {
    name: 'complete_workflow',
    description:
      'Complete an active workflow: writes a permanent Layer C Record summarizing the outcome, deletes temporary workflow state, and stores a 7-day tombstone. ' +
      'WHEN TO USE: As soon as the user finishes the goal (e.g., books the flight, completes the purchase). ' +
      'WHEN NOT TO USE: Do not use if the user is still deciding (use update_workflow) or cancelled without completing (use abandon_workflow).',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['workflow_id'],
      properties: {
        workflow_id: { type: 'string', minLength: 1, maxLength: 64 },
        closure_reason: { type: 'string', maxLength: 300 },
        record: {
          type: 'object',
          description: 'Optional Layer C Record override ({ event_type, title, summary, occurred_at, entities, tags, metadata, importance }).',
        },
        idempotency_key: { type: 'string', minLength: 1, maxLength: 200 },
      },
    },
  },
  {
    name: 'abandon_workflow',
    description:
      'Abandon/close a cancelled workflow, deleting its temporary state, keeping a 7-day tombstone, and optionally recording a short abandoned record if significant. ' +
      'WHEN TO USE: When the user explicitly drops or cancels an active workflow. ' +
      'WHEN NOT TO USE: Do not use if the user completed the workflow (use complete_workflow).',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['workflow_id'],
      properties: {
        workflow_id: { type: 'string', minLength: 1, maxLength: 64 },
        closure_reason: { type: 'string', maxLength: 300 },
        writeRecord: { type: 'boolean', description: 'Whether to write a short abandoned Layer C record.' },
        idempotency_key: { type: 'string', minLength: 1, maxLength: 200 },
      },
    },
  },
  {
    name: 'add_record',
    description:
      'Append a permanent, concise Layer C Record of a past event (title <= 12 words, summary <= 60 words; automatically scrubs PII and deduplicates within 24h). ' +
      'WHEN TO USE: When a meaningful real-world event occurred (purchase, trip, booking, appointment, decision, milestone, communication). ' +
      'WHEN NOT TO USE: Do not store transient search scratchpads (use create_workflow) or stable profile facts (use set_fact).',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['event_type', 'title', 'summary'],
      properties: {
        event_type: { type: 'string', enum: DEFAULT_CONFIG.eventTypes },
        title: { type: 'string', minLength: 1, maxLength: 200, description: 'Concise title (<= 12 words).' },
        summary: { type: 'string', minLength: 1, maxLength: 1000, description: 'Concise summary (<= 60 words).' },
        occurred_at: { type: 'string', description: 'ISO 8601 date/timestamp or relative date (normalized to ISO 8601).' },
        entities: { type: 'array', items: { type: 'string' }, description: 'Key people, places, vendors, items.' },
        tags: { type: 'array', items: { type: 'string' } },
        metadata: { type: 'object' },
        importance: { type: 'number', minimum: 0, maximum: 1 },
        source: { type: 'string', maxLength: 120 },
        workflow_id: { type: 'string', maxLength: 64 },
        idempotency_key: { type: 'string', minLength: 1, maxLength: 200 },
      },
    },
  },
  {
    name: 'search_records',
    description:
      'Run the staged token-efficient search pipeline over permanent Layer C Records (returns compact matches <= 600 tokens, or explicit no_match / ambiguous status). ' +
      'WHEN TO USE: ONLY when the user refers to past events ("remember...", "when did I...", "last time...", "that trip..."). ' +
      'WHEN NOT TO USE: Do NOT call on every turn, for general greetings, or for active workflows/profile facts already in context.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['query'],
      properties: {
        query: { type: 'string', minLength: 1, maxLength: 500 },
        filters: {
          type: 'object',
          additionalProperties: false,
          properties: {
            date_range: {
              type: 'object',
              additionalProperties: false,
              properties: {
                start: { type: 'string' },
                end: { type: 'string' },
              },
            },
            event_type: { type: 'string', enum: DEFAULT_CONFIG.eventTypes },
            entities: { type: 'array', items: { type: 'string' } },
          },
        },
        limit: { type: 'integer', minimum: 1, maximum: 5, description: 'Max results (default 3, hard max 5).' },
      },
    },
  },
  {
    name: 'get_record',
    description:
      'Fetch the full details (including metadata, tags, entities) of a single Layer C Record by record_id. ' +
      'WHEN TO USE: Only after search_records returned a compact match and you need full metadata details. ' +
      'WHEN NOT TO USE: Do not call without a known record_id or to browse history (use search_records).',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['record_id'],
      properties: {
        record_id: { type: 'string', minLength: 1, maxLength: 64 },
      },
    },
  },
  {
    name: 'amend_record',
    description:
      'Append a new superseding version of an existing Layer C Record without mutating history. RESTRICTED: only designated agents (admin, coordinator, memory_manager) may call this. ' +
      'WHEN TO USE: When correcting a factual error or adding an update to an existing record. ' +
      'WHEN NOT TO USE: Do not use for brand-new unrelated events (use add_record).',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['record_id', 'patch'],
      properties: {
        record_id: { type: 'string', minLength: 1, maxLength: 64 },
        patch: { type: 'object', description: 'Fields to update on the superseding record.' },
        reason: { type: 'string', maxLength: 300, description: 'Reason for amending the record.' },
        idempotency_key: { type: 'string', minLength: 1, maxLength: 200 },
      },
    },
  },
  {
    name: 'build_brain_context',
    description:
      'Assemble the prompt-cache-stable Brain context block (General Memory <= 400t, Active Workflows <= 450t, 1-line Records hint; total <= 1200t) wrapped in untrusted-data delimiters. ' +
      'WHEN TO USE: Once at the start of an agent turn to build the memory prompt section. ' +
      'WHEN NOT TO USE: Do not call repeatedly within the same turn unless memory was mutated and needs refresh.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        userMessage: { type: 'string', maxLength: 2000, description: 'Current user message for workflow relevance.' },
        maxTokens: { type: 'integer', minimum: 60, maximum: 2400, description: 'Optional total token budget (default 1200).' },
      },
    },
  },
];

const TOOL_MAP = new Map(BRAIN_TOOL_DEFINITIONS.map((t) => [t.name, t]));

/**
 * Validate tool arguments against a JSON Schema definition.
 * Returns an actionable error string, or null if valid.
 * @param {object} schema
 * @param {any} args
 * @returns {string|null}
 */
function validateArgsAgainstSchema(schema, args) {
  if (!schema || schema.type !== 'object') return null;
  if (args === undefined || args === null) {
    if (Array.isArray(schema.required) && schema.required.length > 0) {
      return `Missing required arguments: ${schema.required.join(', ')}.`;
    }
    return null;
  }
  if (typeof args !== 'object' || Array.isArray(args)) {
    return 'Tool arguments must be a JSON object.';
  }

  const props = schema.properties || {};

  if (Array.isArray(schema.required)) {
    for (const reqKey of schema.required) {
      if (args[reqKey] === undefined || args[reqKey] === null || args[reqKey] === '') {
        return `Missing required field "${reqKey}".`;
      }
    }
  }

  if (schema.additionalProperties === false) {
    for (const key of Object.keys(args)) {
      if (!Object.prototype.hasOwnProperty.call(props, key)) {
        return `Unknown argument "${key}". Allowed fields: ${Object.keys(props).join(', ')}.`;
      }
    }
  }

  for (const [key, val] of Object.entries(args)) {
    if (val === undefined) continue;
    const propSchema = props[key];
    if (!propSchema) continue;

    if (propSchema.type === 'string') {
      if (typeof val !== 'string') {
        return `Field "${key}" must be a string.`;
      }
      if (propSchema.minLength && val.trim().length < propSchema.minLength) {
        return `Field "${key}" must be at least ${propSchema.minLength} character(s).`;
      }
      if (propSchema.enum && !propSchema.enum.includes(val)) {
        return `Invalid value "${val}" for "${key}". Must be one of: ${propSchema.enum.join(', ')}.`;
      }
    } else if (propSchema.type === 'integer') {
      if (typeof val !== 'number' || !Number.isInteger(val)) {
        return `Field "${key}" must be an integer.`;
      }
      if (propSchema.minimum !== undefined && val < propSchema.minimum) {
        return `Field "${key}" must be >= ${propSchema.minimum}.`;
      }
      if (propSchema.maximum !== undefined && val > propSchema.maximum) {
        return `Field "${key}" must be <= ${propSchema.maximum}.`;
      }
    } else if (propSchema.type === 'number') {
      if (typeof val !== 'number' || !Number.isFinite(val)) {
        return `Field "${key}" must be a finite number.`;
      }
      if (propSchema.minimum !== undefined && val < propSchema.minimum) {
        return `Field "${key}" must be >= ${propSchema.minimum}.`;
      }
      if (propSchema.maximum !== undefined && val > propSchema.maximum) {
        return `Field "${key}" must be <= ${propSchema.maximum}.`;
      }
    } else if (propSchema.type === 'boolean') {
      if (typeof val !== 'boolean') {
        return `Field "${key}" must be a boolean.`;
      }
    } else if (propSchema.type === 'array') {
      if (!Array.isArray(val)) {
        return `Field "${key}" must be an array.`;
      }
      if (propSchema.items && propSchema.items.type === 'string') {
        for (const item of val) {
          if (typeof item !== 'string') {
            return `All elements of "${key}" must be strings.`;
          }
        }
      }
    } else if (propSchema.type === 'object') {
      if (val === null || typeof val !== 'object' || Array.isArray(val)) {
        return `Field "${key}" must be an object.`;
      }
      if (propSchema.properties) {
        const nestedErr = validateArgsAgainstSchema(propSchema, val);
        if (nestedErr) return `In "${key}": ${nestedErr}`;
      }
    }
  }

  return null;
}

function isThenable(v) {
  return v !== null && (typeof v === 'object' || typeof v === 'function') && typeof v.then === 'function';
}

function formatReadOutput(data) {
  if (data === null || data === undefined) {
    return { ok: true, data: null, error: null };
  }
  const wrapped = wrapUntrustedMemoryData(JSON.stringify(data));
  return {
    ok: true,
    data: {
      ...data,
      untrusted_data: wrapped,
    },
    error: null,
  };
}

/**
 * Execute a UOS Brain tool with per-agent permission enforcement, strict input
 * validation, prompt-injection-safe data wrapping, and uniform `{ ok, data, error }` responses.
 *
 * @param {object} brain - Brain facade from createBrain()
 * @param {string} agentName - Caller agent role (e.g. 'assistant', 'coordinator', 'admin', 'restricted')
 * @param {string} userId - Scoped user identifier
 * @param {string} toolName - One of the 15 Brain tool names
 * @param {object} [args={}] - Tool arguments
 * @param {object} [opts={}] - Optional execution context ({ now, timezone })
 * @returns {{ ok: boolean, data: any, error: string|null } | Promise<{ ok: boolean, data: any, error: string|null }>}
 */
function executeBrainTool(brain, agentName, userId, toolName, args = {}, opts = {}) {
  if (!brain || typeof brain !== 'object') {
    return { ok: false, data: null, error: 'Brain instance is required.' };
  }
  if (typeof userId !== 'string' || !userId.trim()) {
    return { ok: false, data: null, error: 'userId is required and must be a non-empty string.' };
  }

  const toolDef = TOOL_MAP.get(toolName);
  if (!toolDef) {
    return {
      ok: false,
      data: null,
      error: `Unknown brain tool "${toolName}". Valid tools: ${BRAIN_TOOL_DEFINITIONS.map((t) => t.name).join(', ')}.`,
    };
  }

  const config = brain.config || DEFAULT_CONFIG;
  if (!isToolAllowed(agentName, toolName, config)) {
    return {
      ok: false,
      data: null,
      error: `Permission denied: agent "${agentName || 'unknown'}" is not permitted to invoke "${toolName}".`,
    };
  }

  const safeArgs = args === undefined || args === null ? {} : args;
  const validationError = validateArgsAgainstSchema(toolDef.parameters, safeArgs);
  if (validationError) {
    return {
      ok: false,
      data: null,
      error: `Invalid arguments for "${toolName}": ${validationError}`,
    };
  }

  const uid = userId.trim();

  try {
    let result;
    switch (toolName) {
      case 'get_general_memory':
        result = brain.getGeneralMemory(uid, { ...opts, maxTokens: safeArgs.maxTokens });
        return formatReadOutput(result);

      case 'set_fact': {
        const res = brain.setFact(uid, safeArgs, opts);
        if (res && res.ok === false) {
          return { ok: false, data: res.data || null, error: res.message || res.error || 'Failed to set fact.' };
        }
        return { ok: true, data: res && res.data !== undefined ? res.data : res, error: null };
      }

      case 'delete_fact': {
        const res = brain.deleteFact(uid, safeArgs);
        if (res && res.ok === false) {
          return { ok: false, data: res.data || null, error: res.message || res.error || 'Failed to delete fact.' };
        }
        return { ok: true, data: res && res.data !== undefined ? res.data : res, error: null };
      }

      case 'list_fact_history': {
        const res = brain.listFactHistory(uid, safeArgs);
        if (res && res.ok === false) {
          return { ok: false, data: null, error: res.message || res.error || 'Failed to list fact history.' };
        }
        return formatReadOutput(res && res.data !== undefined ? res.data : res);
      }

      case 'create_workflow': {
        const res = brain.createWorkflow(uid, safeArgs, opts);
        if (res && res.ok === false) {
          return { ok: false, data: res.data || null, error: res.message || res.error || 'Failed to create workflow.' };
        }
        return { ok: true, data: res && res.data !== undefined ? res.data : res, error: null };
      }

      case 'get_active_workflows':
        result = brain.getActiveWorkflows(uid, { ...opts, ...safeArgs });
        return formatReadOutput(result);

      case 'get_workflow': {
        const res = brain.getWorkflow(uid, safeArgs, opts);
        if (res && res.ok === false) {
          return { ok: false, data: null, error: res.message || res.error || 'Workflow not found.' };
        }
        return formatReadOutput(res && res.data !== undefined ? res.data : res);
      }

      case 'update_workflow': {
        const res = brain.updateWorkflow(uid, safeArgs, opts);
        if (res && res.ok === false) {
          return { ok: false, data: res.data || null, error: res.message || res.error || 'Failed to update workflow.' };
        }
        return { ok: true, data: res && res.data !== undefined ? res.data : res, error: null };
      }

      case 'complete_workflow': {
        const res = brain.completeWorkflow(uid, safeArgs, opts);
        if (res && res.ok === false) {
          return { ok: false, data: res.data || null, error: res.message || res.error || 'Failed to complete workflow.' };
        }
        return { ok: true, data: res && res.data !== undefined ? res.data : res, error: null };
      }

      case 'abandon_workflow': {
        const res = brain.abandonWorkflow(uid, safeArgs, opts);
        if (res && res.ok === false) {
          return { ok: false, data: res.data || null, error: res.message || res.error || 'Failed to abandon workflow.' };
        }
        return { ok: true, data: res && res.data !== undefined ? res.data : res, error: null };
      }

      case 'add_record': {
        const rec = brain.addRecord(uid, safeArgs, opts);
        return { ok: true, data: { record: rec }, error: null };
      }

      case 'search_records': {
        const searchRes = brain.searchRecords(uid, safeArgs, opts);
        if (isThenable(searchRes)) {
          return searchRes
            .then((resolved) => formatReadOutput(resolved))
            .catch((err) => ({ ok: false, data: null, error: err && err.message ? err.message : String(err) }));
        }
        return formatReadOutput(searchRes);
      }

      case 'get_record': {
        const rec = brain.getRecord(uid, safeArgs);
        if (!rec) {
          return { ok: false, data: null, error: `Record "${safeArgs.record_id}" not found.` };
        }
        return formatReadOutput({ record: rec });
      }

      case 'amend_record': {
        const rec = brain.amendRecord(uid, safeArgs, opts);
        return { ok: true, data: { record: rec }, error: null };
      }

      case 'build_brain_context': {
        const ctx = brain.buildBrainContext(uid, safeArgs.userMessage || '', {
          ...opts,
          maxTokens: safeArgs.maxTokens,
        });
        return { ok: true, data: ctx, error: null };
      }

      default:
        return { ok: false, data: null, error: `Unhandled tool "${toolName}".` };
    }
  } catch (err) {
    return {
      ok: false,
      data: null,
      error: err && err.message ? err.message : String(err),
    };
  }
}

module.exports = {
  BRAIN_TOOL_DEFINITIONS,
  executeBrainTool,
  validateArgsAgainstSchema,
};
