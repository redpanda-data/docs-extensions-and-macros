'use strict'

const {
  comparePack,
  detectInstallPackChanges,
  buildDocImpact,
  isNotableVersionChange
} = require('../../tools/install-pack-changes')

const PATH = 'install-pack/26.3.yml'

// A pack in the shape of cloudv2's install-pack/26.3.yml, cut down.
function pack ({
  redpanda = '26.3.1',
  varsRedpanda = redpanda,
  oxla = '"1.6.0"',
  connect = '4.120.0',
  consoleTag = 'master-4a5a5bf',
  upgrades = '26.3.20261127121103',
  flags = ['enable-ai-gateway', 'enable-kafka-connect'],
  managed = ['  - name: iceberg_enabled\n    cluster_types: [byoc]', '  - name: log_compression_type'],
  readonly = ['audit_log_num_partitions', 'tls_min_version'],
  tierPartitions = 1000,
  testTierPartitions = 1000
} = {}) {
  return [
    `redpanda_version: ${redpanda}`,
    'vars:',
    `  redpanda_version: ${varsRedpanda}`,
    `  console_image_tag: ${consoleTag}`,
    `  redpanda_connect_version: ${connect}`,
    `  redpanda_oxla_version: ${oxla}`,
    'upgrades_from:',
    `  - ${upgrades} # release 4189`,
    'feature_flags:',
    ...flags.map((f) => `  - ${f}`),
    'customer_managed_configs:',
    ...managed,
    'readonly_cluster_config:',
    ...readonly.map((r) => `  - ${r}`),
    'config_profiles:',
    '  test-tier-aws:',
    '    cloud_provider: aws',
    '    cluster_config:',
    `      topic_partitions_per_shard: ${testTierPartitions}`,
    '  tier-1-aws:',
    '    cloud_provider: aws',
    '    machine_type: i3en.xlarge',
    '    cluster_config:',
    `      topic_partitions_per_shard: ${tierPartitions}`,
    'artifacts:',
    '  go_bins: []',
    ''
  ].join('\n')
}

const kinds = (r) => r.findings.map((f) => `${f.change_kind} ${f.name}`).sort()

describe('install-pack changes', () => {
  test('a property newly customer-managed is reported, with its scope', () => {
    const r = comparePack(PATH, pack(), pack({ managed: ['  - name: iceberg_enabled\n    cluster_types: [byoc]', '  - name: log_compression_type', '  - name: cloud_topics_leaderless_enabled'] }))
    expect(kinds(r)).toEqual(['cloud-property-customer-managed-added cloud_topics_leaderless_enabled'])
    expect(r.findings[0].summary).toMatch(/26\.3 release line can set it \(all cluster types\)/)
    expect(r.findings[0].affected_pages).toEqual(['https://docs.redpanda.com/cloud-data-platform/reference/properties/cluster-properties/'])
  })

  test('a BYOC-only scope change is reported', () => {
    const r = comparePack(PATH, pack(), pack({ managed: ['  - name: iceberg_enabled', '  - name: log_compression_type'] }))
    expect(kinds(r)).toEqual(['cloud-property-scope-changed iceberg_enabled'])
    expect(r.findings[0].summary).toMatch(/from byoc to all cluster types/)
  })

  test('a withdrawn property is reported, and one moved to read-only is reported once', () => {
    const r = comparePack(PATH, pack(), pack({ managed: ['  - name: iceberg_enabled\n    cluster_types: [byoc]'], readonly: ['audit_log_num_partitions', 'tls_min_version', 'log_compression_type'] }))
    expect(kinds(r)).toEqual(['cloud-property-customer-managed-removed log_compression_type'])
    expect(r.findings[0].summary).toMatch(/can still read it/)
  })

  test('read-only properties added and removed are reported', () => {
    const r = comparePack(PATH, pack(), pack({ readonly: ['audit_log_num_partitions', 'sasl_mechanisms'] }))
    expect(kinds(r)).toEqual([
      'cloud-property-readonly-added sasl_mechanisms',
      'cloud-property-readonly-removed tls_min_version'
    ])
  })

  test('a new pack file is a new release line', () => {
    const r = comparePack('install-pack/27.1.yml', null, pack({ redpanda: '27.1.1-rc1' }))
    expect(kinds(r)).toEqual(['cloud-release-line-added install-pack 27.1'])
    expect(r.findings[0].summary).toMatch(/deploying Redpanda 27\.1\.1-rc1/)
  })

  test('a minor bump and a GA are reported; a patch bump is not', () => {
    expect(isNotableVersionChange('26.2.9', '26.3.1')).toBe(true)
    expect(isNotableVersionChange('26.3.1-rc5', '26.3.1')).toBe(true)
    expect(isNotableVersionChange('26.3.1', '26.3.2')).toBe(false)
    expect(isNotableVersionChange('1.5.2', '1.6.0')).toBe(true)
    expect(isNotableVersionChange('master-abc', '26.3.1')).toBe(false)
    const ga = comparePack(PATH, pack({ redpanda: '26.3.1-rc5' }), pack())
    expect(kinds(ga)).toEqual(['cloud-version-changed redpanda_version 26.3'])
    const sql = comparePack(PATH, pack({ oxla: '"1.5.2"' }), pack())
    expect(kinds(sql)).toEqual(['cloud-version-changed redpanda_oxla_version 26.3'])
    expect(sql.findings[0].summary).toMatch(/Redpanda SQL from 1\.5\.2 to 1\.6\.0/)
    expect(comparePack(PATH, pack(), pack({ redpanda: '26.3.2' })).findings).toEqual([])
  })

  test('a version changed only under vars is reported, keyed on the release line', () => {
    const r = comparePack(PATH, pack({ varsRedpanda: '26.3.1-rc5' }), pack())
    expect(kinds(r)).toEqual(['cloud-version-changed redpanda_version 26.3'])
    expect(r.findings[0].summary).toMatch(/from 26\.3\.1-rc5 to 26\.3\.1/)
    // rc1 and rc2 of the same move share a key, so a later push is not sent again.
    const rc1 = comparePack(PATH, pack({ redpanda: '26.2.9' }), pack({ redpanda: '26.3.1-rc1' }))
    const rc2 = comparePack(PATH, pack({ redpanda: '26.2.9' }), pack({ redpanda: '26.3.1-rc2' }))
    expect(rc1.findings[0].name).toBe(rc2.findings[0].name)
  })

  test('console tag, upgrades_from, Connect and test-profile changes are silent', () => {
    const r = comparePack(PATH, pack(), pack({
      consoleTag: 'master-ffffff1',
      upgrades: '26.3.20261201000000',
      connect: '4.121.0',
      testTierPartitions: 2000
    }))
    expect(r.findings).toEqual([])
    expect(r.notes).toEqual([])
  })

  test('feature flags and customer profile changes become notes, not findings', () => {
    const r = comparePack(PATH, pack(), pack({ flags: ['enable-ai-gateway', 'enable-mtls-sasl'], tierPartitions: 1500 }))
    expect(r.findings).toEqual([])
    expect(r.notes).toEqual([
      'install-pack/26.3.yml: feature flags enabled for the 26.3 release line: enable-mtls-sasl',
      'install-pack/26.3.yml: feature flags no longer enabled for the 26.3 release line: enable-kafka-connect',
      'install-pack/26.3.yml: config profile tier-1-aws: cluster_config.topic_partitions_per_shard 1000 -> 1500'
    ])
  })

  test('a pack that does not parse at HEAD reports nothing', () => {
    expect(comparePack(PATH, pack(), 'redpanda_version: [unclosed\n')).toEqual({ findings: [], notes: [] })
  })

  test('paths outside install-pack/<line>.yml are ignored', () => {
    expect(comparePack('install-pack/generate-tiers.py', 'a', 'b')).toEqual({ findings: [], notes: [] })
  })

  test('the same change in two packs is one finding naming both', () => {
    const managed = ['  - name: iceberg_enabled\n    cluster_types: [byoc]', '  - name: log_compression_type', '  - name: group_consumer_protocol_enabled']
    const r = detectInstallPackChanges([
      { path: 'install-pack/26.2.yml', base: pack(), head: pack({ managed }) },
      { path: PATH, base: pack(), head: pack({ managed }) }
    ])
    expect(kinds(r)).toEqual(['cloud-property-customer-managed-added group_consumer_protocol_enabled'])
    expect(r.findings[0].summary).toMatch(/26\.2\.yml[\s\S]*26\.3\.yml/)
  })

  test('the report matches the dispatch schema and caps at ten findings', () => {
    const readonly = Array.from({ length: 12 }, (_, i) => `prop_${String(i).padStart(2, '0')}`)
    const { findings } = detectInstallPackChanges([{ path: PATH, base: pack({ readonly: [] }), head: pack({ readonly }) }])
    const report = buildDocImpact(findings)
    expect(report.findings).toHaveLength(10)
    expect(report.proposed_ticket.title).toMatch(/and 2 more$/)
    for (const f of report.findings) {
      expect(Object.keys(f).sort()).toEqual(['affected_pages', 'change_kind', 'name', 'summary', 'surface'])
      expect(f.affected_pages.every((u) => u.startsWith('https://docs.redpanda.com/'))).toBe(true)
    }
    expect(buildDocImpact([])).toBeNull()
  })
})
