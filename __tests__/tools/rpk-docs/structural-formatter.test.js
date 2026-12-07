'use strict'

// Regressions for the structural formatter: sentence punctuation, lists,
// command blocks, and sample output. Every input is help text from
// docs-data/rpk-v26.3.1.json (raw_tree) in the docs repo.

const {
  formatDescription,
  ensurePeriod
} = require('../../../tools/rpk-docs/generate-rpk-docs.js')
const helpers = require('../../../tools/rpk-docs/helpers')

const render = text => ensurePeriod(formatDescription(text, null))

describe('ensurePeriod', () => {
  // rpk topic storage mode-migration migrate-tiered
  const migrateTiered = [
    "The '--update-default' flag makes new tiered topics use 'tiered_v2', and",
    "updates the default to 'tiered_v2' if it was previously 'tiered_v1':",
    "  * It sets 'default_redpanda_storage_mode_tiered_impl' to 'tiered_v2'.",
    "  * If 'default_redpanda_storage_mode' is 'unset' and",
    "    'cloud_storage_enable_remote_write' is enabled, it also sets",
    "    'default_redpanda_storage_mode' to 'tiered'.",
    'The command waits for every broker to apply the new defaults before it',
    'migrates any topic, and fails if one does not within 30 seconds. Use',
    "'--update-default=false' to keep the cluster defaults."
  ].join('\n')

  test('adds no period inside a wrapped sentence of a paragraph that holds a list', () => {
    const out = ensurePeriod(migrateTiered)
    expect(out).not.toMatch(/(and|sets|before it|Use)\.\n/)
    expect(out).toBe(migrateTiered)
  })

  test('still closes a paragraph that ends in prose after its list', () => {
    expect(ensurePeriod('Migration requires:\n  * one.\n  * two.\nThe command checks all three')).toBe('Migration requires:\n  * one.\n  * two.\nThe command checks all three.')
  })

  // rpk cluster logdirs describe
  test('adds no period before a block when the sentence resumes after it', () => {
    const raw = 'The directory returned is the root directory for partitions. Within Redpanda,\nthe partition data lives underneath the the returned root directory in\n\n    kafka/{topic}/{partition}_{revision}/\n\nwhere revision is a Redpanda internal concept.'
    const out = render(raw)
    expect(out).toContain('the returned root directory in\n\n[,text]')
    expect(out).toContain('where revision is a Redpanda internal concept.')
  })

  test('keeps blank lines and indentation inside a ---- block', () => {
    const out = ensurePeriod('Use this policy:\n\n[,text]\n----\npermit(\n  principal,\n\n  action\n\n);\n----\n\nDone')
    expect(out).toBe('Use this policy:\n\n[,text]\n----\npermit(\n  principal,\n\n  action\n\n);\n----\n\nDone.')
  })

  // rpk generate grafana-dashboard (override content)
  test('keeps a directive that directly follows a block next to it, with no period', () => {
    expect(ensurePeriod('with:\n\n[,bash]\n----\nrpk x\n----\nendif::[]')).toBe('with:\n\n[,bash]\n----\nrpk x\n----\nendif::[]')
  })
})

describe('example captions (helpers.ensurePeriod)', () => {
  // rpk-overrides.json: rpk group seek, rpk cluster partitions transfer-leadership
  test('ends a lead-in caption with a colon', () => {
    expect(helpers.ensurePeriod('or')).toBe('or:')
    expect(helpers.ensurePeriod('To transfer partition leadership for a partition `0` to a broker ID `2`, run')).toMatch(/run:$/)
  })

  test('ends a complete caption with a period', () => {
    expect(helpers.ensurePeriod('Seek group G to June 1st, 2021')).toBe('Seek group G to June 1st, 2021.')
    expect(helpers.ensurePeriod('Lint a file:')).toBe('Lint a file:')
  })
})
