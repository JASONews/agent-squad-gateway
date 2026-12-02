import { appendFileSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const args = process.argv.slice(2);
const scenario = process.env.FAKE_AGY_SCENARIO ?? 'text';
const recordPath = process.env.FAKE_AGY_RECORD;
const home = process.env.FAKE_AGY_HOME;
const conversationId = process.env.FAKE_AGY_CONVERSATION
  ?? '11111111-2222-4333-8444-555555555555';
const modern = scenario.startsWith('modern');

function record(value) {
  if (recordPath) appendFileSync(recordPath, `${JSON.stringify(value)}\n`);
}

function writeConversation() {
  if (!home || scenario === 'missing-conversation') return;
  const cacheDirectory = join(home, '.gemini', 'antigravity-cli', 'cache');
  mkdirSync(cacheDirectory, { recursive: true });
  const cachePath = join(cacheDirectory, 'last_conversations.json');
  let cache = {};
  try {
    cache = JSON.parse(readFileSync(cachePath, 'utf8'));
  } catch {
    // The fixture starts with an empty cache when no valid one exists.
  }
  cache[realpathSync(process.cwd())] = conversationId;
  writeFileSync(cachePath, JSON.stringify(cache));
}

if (args.length === 1 && args[0] === '--version') {
  record({ kind: 'probe', args });
  if (scenario === 'cancel-probe') {
    process.on('SIGINT', () => {
      record({ kind: 'signal', signal: 'SIGINT' });
      process.exit(130);
    });
    setInterval(() => undefined, 1_000);
  } else {
    process.stdout.write(`Antigravity CLI ${modern ? '1.5.22' : '1.1.1'}\n`);
  }
} else if (args.length === 1 && args[0] === '--help') {
  record({ kind: 'probe', args });
  process.stderr.write([
    'Usage: agy [options]',
    '--sandbox',
    '--model',
    ...(modern ? [
      '--effort',
      '--disable-slash-commands',
      '--output-format <format> (text, json, stream-json)',
      '--json-schema <schema>',
    ] : []),
    '--print-timeout',
    '--conversation',
    '--print',
    '',
  ].join('\n'));
} else if (args.length === 1 && args[0] === 'models') {
  record({ kind: 'probe', args });
  process.stdin.resume();
  process.stdin.once('end', () => {
    process.stderr.write('Fetching available models...\n');
    if (scenario === 'modern-catalog') {
      process.stdout.write([
        'gemini-4-neon-xhigh\tGemini 4 Neon (XHigh)',
        'gemini-4-neon-xhigh\tGemini 4 Neon (XHigh)',
        'Orchestrator\tOrchestrator',
        '',
      ].join('\n'));
      return;
    }
    process.stdout.write([
      'Available models:',
      '- Gemini 3.5 Flash (High)',
      '- Claude Sonnet 4.6 (Thinking)',
      '',
    ].join('\n'));
  });
} else {
  record({ kind: 'invocation', args });

  if (scenario === 'nonzero') {
    process.stderr.write('Sensitive Antigravity fixture credential: secret-token\n');
    process.exitCode = 7;
  } else if (scenario === 'oversized') {
    process.stdout.write('x'.repeat((1024 * 1024) + 1));
  } else if (scenario === 'cancel') {
    process.on('SIGINT', () => {
      record({ kind: 'signal', signal: 'SIGINT' });
      process.exit(130);
    });
    setInterval(() => undefined, 1_000);
  } else if (modern) {
    if (scenario === 'modern-malformed') {
      process.stdout.write('{"conversation_id":');
    } else {
      const conversationIndex = args.indexOf('--conversation');
      const resumedConversation = conversationIndex === -1
        ? conversationId
        : args[conversationIndex + 1];
      const prompt = args.at(-1) ?? '';
      const structured = { type: 'assistant_text', content: 'final answer' };
      const usesSchema = args.includes('--json-schema');
      if (usesSchema && JSON.parse(args[args.indexOf('--json-schema') + 1]).type !== 'object') {
        process.stderr.write('--json-schema requires an object root\n');
        process.exit(1);
      }
      const response = usesSchema
        ? `{"type":"assistant_text","content":"draft only"}\n${JSON.stringify(structured)}\n`
        : prompt.includes('Required response schema:')
          ? '{"type":"tool_calls","tool_calls":[{"name":"choose_color","arguments":{"name":"blue"}}]}\n'
          : 'final answer\n';
      process.stdout.write(JSON.stringify({
        conversation_id: scenario === 'modern-wrong-id'
          ? '99999999-8888-4777-8666-555555555555'
          : resumedConversation,
        status: 'SUCCESS',
        response,
        ...(usesSchema && scenario !== 'modern-missing-structured' ? {
          structured_output: structured,
          json_schema: JSON.parse(args[args.indexOf('--json-schema') + 1]),
        } : {}),
        prompt_received: prompt.length > 0,
      }));
    }
  } else {
    if (!args.includes('--conversation')) writeConversation();
    const prompt = args.at(-1) ?? '';
    process.stdout.write(prompt.includes('Required response schema:')
      ? '{"type":"assistant_text","content":"final answer"}\n'
      : 'final answer\n');
  }
}
