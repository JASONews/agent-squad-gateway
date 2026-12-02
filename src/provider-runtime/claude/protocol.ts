import { z } from 'zod';

const initEventSchema = z.object({
  type: z.literal('system'),
  subtype: z.literal('init'),
  session_id: z.string().min(1),
  tools: z.array(z.unknown()).optional(),
  mcp_servers: z.array(z.unknown()).optional(),
  slash_commands: z.array(z.unknown()).optional(),
  skills: z.array(z.unknown()).optional(),
  agents: z.array(z.unknown()).optional(),
  plugins: z.array(z.unknown()).optional(),
  permissionMode: z.string().optional(),
});

const streamEventSchema = z.object({
  type: z.literal('stream_event'),
  session_id: z.string().min(1).optional(),
  event: z.unknown(),
});

const assistantEventSchema = z.object({
  type: z.literal('assistant'),
  session_id: z.string().min(1).optional(),
  message: z.unknown(),
});

const resultEventSchema = z.object({
  type: z.literal('result'),
  subtype: z.string(),
  is_error: z.boolean(),
  session_id: z.string().min(1),
  result: z.string().optional(),
  structured_output: z.unknown().optional(),
});

const rawClaudeEventSchema = z.discriminatedUnion('type', [
  initEventSchema,
  streamEventSchema,
  assistantEventSchema,
  resultEventSchema,
]);

const textDeltaSchema = z.object({
  type: z.literal('content_block_delta'),
  delta: z.object({
    type: z.literal('text_delta'),
    text: z.string(),
  }),
});

const contentBlockStartSchema = z.object({
  type: z.literal('content_block_start'),
  content_block: z.object({ type: z.string() }).passthrough(),
}).passthrough();

const ignoredStreamEventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('message_start') }).passthrough(),
  z.object({ type: z.literal('content_block_stop') }).passthrough(),
  z.object({ type: z.literal('message_delta') }).passthrough(),
  z.object({ type: z.literal('message_stop') }).passthrough(),
]);

const assistantMessageSchema = z.object({
  content: z.array(z.object({ type: z.string() }).passthrough()),
}).passthrough();

export type ClaudeEvent =
  | z.infer<typeof initEventSchema>
  | { type: 'schema_delta'; session_id?: string; delta: string }
  | {
      type: 'stream_event';
      session_id?: string;
      event: {
        type: 'content_block_delta';
        delta: { type: 'text_delta'; text: string };
      };
    }
  | z.infer<typeof assistantEventSchema>
  | z.infer<typeof resultEventSchema>;

export class ClaudeAdapterError extends Error {
  constructor(readonly code: 'adapter_protocol_error' | 'adapter_capability_unsupported' | 'adapter_provider_failed') {
    super(code);
    this.name = 'ClaudeAdapterError';
  }
}

function protocolError(): never {
  throw new ClaudeAdapterError('adapter_protocol_error');
}

function isEmpty(value: unknown[] | undefined): boolean {
  return Array.isArray(value) && value.length === 0;
}

const INERT_BUILTIN_AGENTS = new Set(['claude', 'Explore', 'general-purpose', 'Plan']);

function safeTools(tools: unknown[] | undefined, schema: boolean): boolean {
  return Array.isArray(tools) && tools.every((tool) => schema && tool === 'StructuredOutput');
}

function safeAgents(event: z.infer<typeof initEventSchema>, schema: boolean): boolean {
  // The CLI lists built-in agent names even when Agent/Task are denied and not in tools.
  return isEmpty(event.agents) || (safeTools(event.tools, schema) && event.permissionMode === 'dontAsk'
    && Array.isArray(event.agents) && event.agents.every((name) => typeof name === 'string' && INERT_BUILTIN_AGENTS.has(name)));
}

export function hasStrictIsolationEvidence(event: Extract<ClaudeEvent, { type: 'system' }>, schema: boolean): boolean {
  return safeTools(event.tools, schema)
    && isEmpty(event.mcp_servers)
    && isEmpty(event.slash_commands)
    && isEmpty(event.skills)
    && safeAgents(event, schema)
    && isEmpty(event.plugins)
    && event.permissionMode === 'dontAsk';
}

function assertEmptyCustomization(event: z.infer<typeof initEventSchema>, schema: boolean): void {
  if ((event.tools && !safeTools(event.tools, schema)) || (event.agents && !safeAgents(event, schema))) protocolError();
  for (const value of [
    event.mcp_servers,
    event.slash_commands,
    event.skills,
    event.plugins,
  ]) {
    if (value && value.length > 0) protocolError();
  }
}

export function createClaudeEventParser(schema: boolean): (line: string) => ClaudeEvent | null {
  let session: string | undefined;
  let schemaTool = false;
  let schemaBlock: number | undefined;
  let schemaToolId: string | undefined;
  function rememberTool(block: Record<string, unknown>): void {
    if (!schemaTool || block.name !== 'StructuredOutput' || typeof block.id !== 'string' || !block.id
      || (schemaToolId !== undefined && schemaToolId !== block.id)) protocolError();
    schemaToolId = block.id;
  }
  return (line) => {
    let value;
    try { value = JSON.parse(line); } catch { return protocolError(); }
    if (session && value?.session_id && value.session_id !== session) protocolError();
    if (value?.type === 'system' && (value.subtype === 'ui_invalidate' || value.subtype === 'status')) return null;
    if (value?.type === 'rate_limit_event') return null;
    if (value?.type === 'user' && schemaToolId && value.session_id === session) {
      const content = value.message?.content;
      if (Array.isArray(content) && content.length === 1 && content[0]?.type === 'tool_result'
        && content[0].tool_use_id === schemaToolId) return null;
      return protocolError();
    }
    const parsed = rawClaudeEventSchema.safeParse(value);
    if (!parsed.success) return protocolError();
    const event = parsed.data;
    if (event.type === 'system') {
      assertEmptyCustomization(event, schema);
      session = event.session_id;
      schemaTool = schema && event.tools?.includes('StructuredOutput') === true;
      return event;
    }
    if (!session) return protocolError();
    if (event.type === 'assistant') {
      const message = assistantMessageSchema.safeParse(event.message);
      if (!message.success) return protocolError();
      for (const block of message.data.content) {
        if (block.type === 'tool_use') rememberTool(block);
        else if (!['text', 'thinking', 'redacted_thinking'].includes(block.type)) return protocolError();
      }
      return event;
    }
    if (event.type === 'result') return event;
    const raw = value.event;
    const start = contentBlockStartSchema.safeParse(raw);
    if (start.success) {
      const block = start.data.content_block;
      if (block.type === 'tool_use') {
        rememberTool(block);
        if (!Number.isSafeInteger(raw.index)) return protocolError();
        schemaBlock = raw.index;
      } else if (!['text', 'thinking', 'redacted_thinking'].includes(block.type)) return protocolError();
      return null;
    }
    if (raw?.type === 'content_block_delta') {
      if (raw.delta?.type === 'thinking_delta' || raw.delta?.type === 'signature_delta') return null;
      if (raw.delta?.type === 'input_json_delta') {
        if (!schemaTool || schemaBlock === undefined || raw.index !== schemaBlock
          || typeof raw.delta.partial_json !== 'string') return protocolError();
        return { type: 'schema_delta', session_id: event.session_id, delta: raw.delta.partial_json };
      }
      const delta = textDeltaSchema.safeParse(raw);
      if (delta.success) return schemaTool ? null : { type: 'stream_event', session_id: event.session_id, event: delta.data };
    }
    if (raw?.type === 'content_block_stop' && raw.index === schemaBlock) schemaBlock = undefined;
    if (ignoredStreamEventSchema.safeParse(raw).success) return null;
    return protocolError();
  };
}
