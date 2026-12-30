import { describe, expect, it } from 'vitest'
import { cleanStructuredStreamText } from './workflow-output-sanitizer'
import { stripCliStartupNoise, stripCliStartupNoiseChunks } from './cli-startup-noise'

describe('cli startup noise', () => {
  const banner = 'Hooks loaded with 8 errors. See /hooks or grok inspect.'

  it('strips the Grok hooks banner from live chunks and cleaned summaries', () => {
    expect(stripCliStartupNoise(`${banner}\n`)).toBe('')
    expect(stripCliStartupNoise(`${banner}\n真实错误\n`)).toBe('真实错误\n')
    expect(stripCliStartupNoiseChunks([banner, '计字完成：128'])).toEqual(['计字完成：128'])
    expect(
      cleanStructuredStreamText(
        [
          banner,
          '{"type":"assistant","message":{"content":[{"type":"text","text":"Final Answer"}]}}'
        ].join('\n')
      )
    ).toBe('Final Answer')
  })
})
