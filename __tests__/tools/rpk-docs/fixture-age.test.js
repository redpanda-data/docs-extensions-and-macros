'use strict'

const { fixtureLag, latestSnapshotName, withinOneRelease } = require('../../../tools/rpk-docs/fixture-age')

describe('latestSnapshotName', () => {
  test('picks the newest rpk-v*.json and ignores dev, local, and diff files', () => {
    expect(latestSnapshotName([
      'rpk-v26.2.2.json', 'rpk-v26.3.1-rc7.json', 'rpk-v26.3.1.json', 'rpk-vdev.json', 'rpk-vlocal.json',
      'rpk-diff-v26.3.1-rc7_to_v26.3.1.json', 'rpk-overrides.json'
    ])).toBe('rpk-v26.3.1.json')
    expect(latestSnapshotName(['rpk-v26.3.1.json', 'rpk-v26.4.1-rc2.json'])).toBe('rpk-v26.4.1-rc2.json')
    expect(latestSnapshotName(['rpk-vdev.json'])).toBe(null)
  })
})

describe('withinOneRelease', () => {
  test.each([
    ['0.2.139', '0.2.139', true],
    ['0.2.138', '0.2.139', true],
    ['4.119.2', '4.120.0', true],
    ['26.2.7', '27.0.0', true],
    ['0.2.137', '0.2.139', false],
    ['0.2.100', '0.2.139', false],
    ['4.118.0', '4.120.0', false],
    ['0.2.140', '0.2.139', true]
  ])('%s against %s', (fixture, live, expected) => {
    expect(withinOneRelease(fixture, live)).toBe(expected)
  })
})

describe('fixtureLag', () => {
  const live = { rpk_version: 'v26.3.1', plugin_versions: { ai: '0.2.139', connect: '4.120.0', check: '0.2.0' } }
  const names = ['rpk-v26.2.1.json', 'rpk-v26.2.2.json', 'rpk-v26.3.1-rc7.json', 'rpk-v26.3.1.json']

  test('a fixture one release behind passes', () => {
    expect(fixtureLag({ rpk_version: 'v26.2.2', plugin_versions: { ai: '0.2.138', connect: '4.120.0', check: '0.2.0' } }, live, names)).toEqual([])
  })

  test('plugin patch releases do not count as lag', () => {
    expect(fixtureLag({ rpk_version: 'v26.3.1', plugin_versions: { ai: '0.2.127', connect: '4.119.3', check: '0.2.0' } }, live, names)).toEqual([])
  })

  test('a plugin two minor versions behind fails', () => {
    expect(fixtureLag({ rpk_version: 'v26.3.1', plugin_versions: { ai: '0.2.139', connect: '4.118.5', check: '0.2.0' } }, live, names)).toEqual([
      'rpk connect 4.118.5 is more than one minor release behind docs main (4.120.0)'
    ])
  })

  test('the frozen v26.2.2 fixture from DOC-2686 fails on its plugins', () => {
    expect(fixtureLag({ rpk_version: 'v26.2.2', plugin_versions: { ai: '0.2.100', connect: '4.106.0', k8s: '26.2.2' } }, live, names)).toEqual([
      'rpk connect 4.106.0 is more than one minor release behind docs main (4.120.0)',
      'rpk check 0.2.0 is on docs main but not in the fixture'
    ])
  })

  test('two rpk releases behind fails', () => {
    expect(fixtureLag({ rpk_version: 'v26.2.1', plugin_versions: live.plugin_versions }, live, names)).toEqual([
      'rpk v26.2.1 is 2 releases behind docs main (26.2.2, 26.3.1)'
    ])
  })
})
