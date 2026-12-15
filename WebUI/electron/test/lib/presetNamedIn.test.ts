import { describe, expect, it } from 'vitest'
import { presetNamedIn, workflowForCall } from '@/lib/comfyToolRepair'

describe('presetNamedIn', () => {
  const names = ['Draft Image', 'Pro Image', 'Image']

  it('finds a preset named in any case', () => {
    expect(presetNamedIn('Generate a draft image of a dog', names)).toBe('Draft Image')
  })

  it('prefers the longest name', () => {
    expect(presetNamedIn('use Pro Image please', names)).toBe('Pro Image')
  })

  it('matches whole phrases only', () => {
    expect(presetNamedIn('some imagery', names)).toBeUndefined()
  })

  it('finds nothing when no preset is named', () => {
    expect(presetNamedIn('a dog on a beach', names)).toBeUndefined()
  })
})

describe('workflowForCall', () => {
  const offered = ['Draft Image', 'Photo', 'Fancy']

  it('runs the preset the prompt names over an empty workflow or the default', () => {
    expect(workflowForCall(undefined, 'a draft image of a dog', offered, 'Photo')).toBe(
      'Draft Image',
    )
    expect(workflowForCall('Photo', 'a draft image of a dog', offered, 'Photo')).toBe('Draft Image')
  })

  it('keeps another preset the model picked', () => {
    expect(workflowForCall('Fancy', 'a draft image of a dog', offered, 'Photo')).toBeUndefined()
  })

  it('maps a listed name with its media type suffix or another case', () => {
    expect(workflowForCall('Draft Image (image)', 'a dog', offered, 'Photo')).toBe('Draft Image')
    expect(workflowForCall('draft image', 'a dog', offered, 'Photo')).toBe('Draft Image')
  })

  it('leaves a workflow it cannot place, or a call naming nothing, alone', () => {
    expect(workflowForCall('Unknown', 'a dog', offered, 'Photo')).toBeUndefined()
    expect(workflowForCall(undefined, 'a dog', offered, 'Photo')).toBeUndefined()
  })
})
