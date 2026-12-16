import { describe, expect, it } from 'vitest'
import { filterModelChoices, llmModelChoices, type ChoiceModel } from './llmModelChoices'

function model(
  name: string,
  type: ChoiceModel['type'],
  extra: Partial<ChoiceModel> = {},
): ChoiceModel {
  return { name, type, isPredefined: true, ...extra }
}

const gatedPreset = {
  type: 'chat',
  requiresVision: true,
  requiresCoding: true,
  requiresAgentic: true,
}

describe('llmModelChoices', () => {
  it('exempts cloud models from preset requirements', () => {
    const models = [
      model('no-vision', 'cloud', { supportsVision: false }),
      model('no-coding', 'cloud', { supportsCoding: undefined }),
    ]
    const names = llmModelChoices(models, {
      backend: 'cloud',
      preset: gatedPreset,
      onNpu: false,
      phisonSsdDetected: false,
    }).map((m) => m.name)
    expect(names).toEqual(['no-vision', 'no-coding'])
  })

  it('applies preset requirements to local models', () => {
    const models = [
      model('visionary', 'llamaCPP', { supportsVision: true }),
      model('blind', 'llamaCPP', { supportsVision: false }),
    ]
    const names = llmModelChoices(models, {
      backend: 'llamaCPP',
      preset: { type: 'chat', requiresVision: true },
      onNpu: false,
      phisonSsdDetected: false,
    }).map((m) => m.name)
    expect(names).toEqual(['visionary'])
  })

  it('sorts favorites first', () => {
    const models = [model('a', 'llamaCPP'), model('b', 'llamaCPP', { favorite: true })]
    const names = llmModelChoices(models, {
      backend: 'llamaCPP',
      preset: null,
      onNpu: false,
      phisonSsdDetected: false,
    }).map((m) => m.name)
    expect(names).toEqual(['b', 'a'])
  })

  it('offers unverified agentic to a gated preset rather than hiding it', () => {
    const models = [model('custom', 'llamaCPP', { isPredefined: false })]
    const names = llmModelChoices(models, {
      backend: 'llamaCPP',
      preset: { type: 'chat', requiresAgentic: true },
      onNpu: false,
      phisonSsdDetected: false,
    }).map((m) => m.name)
    expect(names).toEqual(['custom'])
  })
})

describe('filterModelChoices', () => {
  it('matches the search against the label and the file name', () => {
    const models = [
      model('Qwen3.5-9B-Q4_K_M.gguf', 'llamaCPP'),
      model('owner---repo/Qwen3.5-4B-Q8_0.gguf', 'llamaCPP'),
      model('LFM2.5-350M.gguf', 'llamaCPP'),
    ]
    const pick = (search: string) =>
      filterModelChoices(models, { search, capabilities: [] }).map((m) => m.name)
    expect(pick('qwen')).toEqual(['Qwen3.5-9B-Q4_K_M.gguf', 'owner---repo/Qwen3.5-4B-Q8_0.gguf'])
    expect(pick('Q4_K_M')).toEqual(['Qwen3.5-9B-Q4_K_M.gguf'])
    expect(pick('llama')).toEqual([])
  })

  it('filters cloud rows by their advertised or assumed capabilities', () => {
    const models = [
      model('sees', 'cloud', { supportsVision: true }),
      model('blind', 'cloud', { supportsVision: false }),
    ]
    const names = filterModelChoices(models, { search: '', capabilities: ['vision'] }).map(
      (m) => m.name,
    )
    expect(names).toEqual(['sees'])
  })

  it('offers unknown-agentic cloud rows under the Agentic filter, dropping only an explicit no', () => {
    const models = [
      model('unmarked', 'cloud'),
      model('marked', 'cloud', { supportsAgentic: true }),
      model('rejected', 'cloud', { supportsAgentic: false }),
    ]
    expect(
      filterModelChoices(models, { search: '', capabilities: ['agentic'] }).map((m) => m.name),
    ).toEqual(['unmarked', 'marked'])
  })

  it('keeps every model when no capability is toggled', () => {
    const models = [model('a', 'cloud', { supportsVision: false }), model('b', 'cloud')]
    expect(filterModelChoices(models, { search: '', capabilities: [] })).toHaveLength(2)
  })
})
