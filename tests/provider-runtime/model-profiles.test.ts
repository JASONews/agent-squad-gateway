import { describe, expect, it } from 'vitest';
import {
  OFFICIAL_GATEWAY_MODEL_PROFILE_CATALOG_VERSION,
  resolveGatewayModelProfile,
  withModelProfiles,
} from '../../src/provider-runtime/model-profiles.js';
import type {
  ModelProfileCatalogByCli,
  ProviderCapabilities,
} from '../../src/provider-runtime/types.js';

function capabilities(): ProviderCapabilities {
  return {
    available: true,
    version: '1.0.0',
    verified: false,
    modelSelection: true,
    effortSelection: true,
    modelOptions: [],
    isolationLevel: 'best_effort',
    streamingMode: 'native',
    toolBridge: 'structured_output',
    resume: true,
    cancellation: true,
  };
}

describe('Gateway model profiles', () => {
  it('resolves official model and effort profiles', () => {
    const profile = resolveGatewayModelProfile(
      'codex',
      'gpt-5.6-luna',
      {},
      'max',
    );

    expect(OFFICIAL_GATEWAY_MODEL_PROFILE_CATALOG_VERSION).toBe(3);
    expect(profile).toMatchObject({
      source: 'official_default',
      selectedEffort: 'max',
      costTier: 'medium',
      latencyTier: 'medium',
      priority: 92,
    });
    expect(profile?.strengths).toEqual([
      'More reliable edge-case handling while retaining strong cost/performance',
    ]);
  });

  it('profiles Carbon and both the bare and suffixed native Orchestrator IDs', () => {
    expect(resolveGatewayModelProfile('antigravity', 'gemini-4-carbon-medium')?.recommendedFor)
      .toContain('complex_debugging');
    for (const id of ['gemini-pro-orchestrator', 'gemini-pro-orchestrator-argon']) {
      expect(resolveGatewayModelProfile('antigravity', id)?.recommendedFor).toContain('multi_step_implementation');
    }
  });

  it('merges broad and exact user overrides after official defaults', () => {
    const overrides: ModelProfileCatalogByCli = {
      codex: {
        '*': {
          costTier: 'unknown',
          effortProfiles: {
            max: { priority: 97 },
          },
        },
        'gpt-5.6-luna': {
          strengths: ['Local deployment specialty'],
          weaknesses: [],
        },
      },
    };

    expect(resolveGatewayModelProfile(
      'codex',
      'gpt-5.6-luna',
      overrides,
      'max',
    )).toMatchObject({
      source: 'merged',
      selectedEffort: 'max',
      strengths: ['Local deployment specialty'],
      weaknesses: [],
      costTier: 'unknown',
      priority: 97,
    });
  });

  it('supports user-only profiles for custom models', () => {
    const overrides: ModelProfileCatalogByCli = {
      opencode: {
        'local/*': {
          summary: 'Local model route.',
          costTier: 'low',
        },
      },
    };

    expect(resolveGatewayModelProfile('opencode', 'local/test', overrides))
      .toEqual({
        summary: 'Local model route.',
        costTier: 'low',
        source: 'user_override',
      });
    expect(resolveGatewayModelProfile('opencode', 'unprofiled/model', overrides))
      .toBeUndefined();
  });

  it('matches provider labels and includes Cursor defaults in scan output', () => {
    const antigravity = withModelProfiles('antigravity', {
      ...capabilities(),
      modelOptions: [{
        id: 'opaque-id',
        label: 'Gemini 3.5 Flash (High)',
        effortOptions: null,
      }],
    });
    const cursor = withModelProfiles('cursor', {
      ...capabilities(),
      modelOptions: [{
        id: 'gpt-5.6-sol-max',
        label: 'GPT-5.6 Sol 1M Max',
        effortOptions: null,
      }],
    });

    expect(antigravity.modelOptions?.[0]?.profile).toMatchObject({
      source: 'official_default',
      costTier: 'low',
      latencyTier: 'fast',
    });
    expect(cursor.modelOptions?.[0]?.profile).toMatchObject({
      source: 'official_default',
      recommendedFor: expect.arrayContaining(['code_review']),
    });
  });

  it('filters nested effort hints to finite provider options and keeps supported overrides', () => {
    const overrides: ModelProfileCatalogByCli = {
      codex: {
        'gpt-5.6-sol': {
          effortProfiles: {
            high: { summary: 'Team high-effort guidance.', priority: 96 },
          },
        },
      },
    };
    const finite = withModelProfiles('codex', {
      ...capabilities(),
      modelOptions: [{
        id: 'gpt-5.6-sol',
        label: 'gpt-5.6-sol',
        effortOptions: ['high', 'max'],
      }],
    }, overrides).modelOptions?.[0];

    expect(finite?.effortOptions).toEqual(['high', 'max']);
    expect(Object.keys(finite?.profile?.effortProfiles ?? {})).toEqual(['high', 'max']);
    expect(finite?.profile?.effortProfiles?.high).toMatchObject({
      summary: 'Team high-effort guidance.',
      priority: 96,
    });
    expect(finite?.profile?.source).toBe('merged');

    const advisory = withModelProfiles('codex', {
      ...capabilities(),
      modelOptions: [{
        id: 'gpt-5.6-sol',
        label: 'gpt-5.6-sol',
        effortOptions: null,
      }],
    }).modelOptions?.[0];
    expect(Object.keys(advisory?.profile?.effortProfiles ?? {}))
      .toEqual(['high', 'xhigh', 'max']);
  });

  it('omits effort hints for fixed Antigravity variants and Orchestrator', () => {
    const profiled = withModelProfiles('antigravity', {
      ...capabilities(),
      modelOptions: [
        {
          id: 'gemini-4-argon-max',
          label: 'gemini-4-argon-max',
          effortOptions: [],
        },
        {
          id: 'gemini-pro-orchestrator',
          label: 'gemini-pro-orchestrator',
          effortOptions: [],
        },
      ],
    }).modelOptions;

    expect(profiled?.[0]?.profile).not.toHaveProperty('effortProfiles');
    expect(profiled?.[1]?.profile).not.toHaveProperty('effortProfiles');
    expect(profiled?.map((option) => option.effortOptions)).toEqual([[], []]);
  });
});
