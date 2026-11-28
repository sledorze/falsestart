/**
 * `falsestart calibrate`'s arguments: what is accepted, and every combination refused with a
 * reason rather than run with a guess.
 */
import { describe, expect, it } from '@effect/vitest'
import { CALIBRATE_USAGE, parseCalibrateArguments } from './calibrate.ts'
import { parseArguments } from './options.ts'

describe('the calibrate arguments', () => {
  it('reads every flag', () => {
    expect(
      parseCalibrateArguments([
        '--endpoint',
        'http://127.0.0.1:8080',
        '--label',
        'lev-Q5_K_M',
        '--device',
        'gpu',
        '--refinements',
        'my-refinements',
        '--only',
        'events-not-crud',
        '--write',
      ]),
    ).toEqual({
      _tag: 'Calibrate',
      device: 'gpu',
      endpoint: 'http://127.0.0.1:8080',
      label: 'lev-Q5_K_M',
      list: false,
      only: 'events-not-crud',
      refinements: 'my-refinements',
      write: true,
    })
  })

  it('needs only an endpoint to measure', () => {
    expect(parseCalibrateArguments(['--endpoint', 'http://x'])).toMatchObject({
      _tag: 'Calibrate',
      device: undefined,
      label: undefined,
      list: false,
      write: false,
    })
  })

  it('lists with no endpoint at all, for one refinement if asked', () => {
    expect(parseCalibrateArguments(['--list', '--refinements', 'r', '--only', 'x'])).toMatchObject({
      only: 'x',
    })
    expect(parseCalibrateArguments(['--list', '--refinements', 'r'])).toMatchObject({
      _tag: 'Calibrate',
      endpoint: undefined,
      list: true,
      refinements: 'r',
    })
  })

  it('prints its own usage for --help and -h, wherever they appear', () => {
    expect(parseCalibrateArguments(['--endpoint', 'x', '--help'])).toEqual({ _tag: 'Help', text: CALIBRATE_USAGE })
    expect(parseCalibrateArguments(['-h'])).toEqual({ _tag: 'Help', text: CALIBRATE_USAGE })
  })

  it.each([
    [[], 'calibrate needs --endpoint <url> (or --list)'],
    [['--endpoint'], '--endpoint needs a value'],
    [['--endpoint', '--write'], '--endpoint needs a value'],
    [['--endpoint', 'a', '--endpoint', 'b'], '--endpoint can be given once'],
    [['--endpoint', 'a', '--rules', 'r'], 'unrecognised argument to calibrate: --rules'],
    [['--endpoint', 'a', 'stray'], 'unrecognised argument to calibrate: stray'],
    [['--list', '--endpoint', 'a'], '--list reads stored measurements; it takes no --endpoint'],
    [['--list', '--label', 'x', '--device', 'gpu'], '--list reads stored measurements; it takes no --label, --device'],
    [['--list', '--write'], '--list reads stored measurements; it takes no --write'],
    [
      ['--endpoint', 'a', '--write'],
      '--write needs --device: a stored latency without the hardware it ran on is not reusable',
    ],
  ])('refuses %j', (args, problem) => {
    expect(parseCalibrateArguments(args)).toEqual({ _tag: 'Invalid', problem })
  })

  it('documents every flag it accepts', () => {
    for (const flag of ['--endpoint', '--label', '--device', '--refinements', '--only', '--write', '--list']) {
      expect(CALIBRATE_USAGE).toContain(`  ${flag}`)
    }
  })
})

describe('parseArguments dispatching calibrate', () => {
  it('hands everything after `calibrate` to the calibrate parser, help included', () => {
    expect(parseArguments(['calibrate', '--help'])).toEqual({ _tag: 'Help', text: CALIBRATE_USAGE })
    expect(parseArguments(['calibrate', '--list'])).toMatchObject({ _tag: 'Calibrate', list: true })
  })

  it('does not accept the hook flags inside calibrate', () => {
    expect(parseArguments(['calibrate', '--list', '--preset', 'all'])).toEqual({
      _tag: 'Invalid',
      problem: 'unrecognised argument to calibrate: --preset',
    })
  })

  it('treats `calibrate` anywhere but first as what it always was: an unrecognised argument', () => {
    expect(parseArguments(['--preset', 'all', 'calibrate'])).toMatchObject({ _tag: 'Invalid' })
  })

  it('names calibrate in the hook usage', () => {
    const help = parseArguments(['--help'])

    expect(help._tag === 'Help' ? help.text : '').toContain('falsestart calibrate [options]')
  })
})
