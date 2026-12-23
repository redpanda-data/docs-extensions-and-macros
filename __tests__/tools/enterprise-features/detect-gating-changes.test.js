'use strict'

const fs = require('fs')
const path = require('path')
const {
  detectGatingChanges,
  buildDocImpact,
  enterprisePropertyNames,
  ENUM_HEADER } = require('../../../tools/enterprise-features/detect-gating-changes')

const CONFIG_HEADER = 'src/v/config/configuration.h'
const CONFIG_SOURCE = 'src/v/config/configuration.cc'

const fixture = (name) => fs.readFileSync(path.join(__dirname, '..', '..', 'fixtures', 'enterprise-gating', name), 'utf8')

// A hand-built diff of the enum header, so each test states exactly which
// lines changed. Context lines are real neighbours from the header.
function enumDiff (hunkLines, { header = 'enum class license_required_feature {' } = {}) {
  return [
    `diff --git a/${ENUM_HEADER} b/${ENUM_HEADER}`,
    'index 1111111..2222222 100644',
    `--- a/${ENUM_HEADER}`,
    `+++ b/${ENUM_HEADER}`,
    `@@ -34,6 +34,7 @@ ${header}`,
    ...hunkLines,
    ''
  ].join('\n')
}

describe('detectGatingChanges: license_required_feature enum', () => {
  test('the PR that was missed (streaming-enterprise 579) yields one added-feature finding', () => {
    // Real hunks from the PR: the enum member and the format_to case.
    const findings = detectGatingChanges(fixture('se-579-enum-added.patch'))
    expect(findings).toEqual([expect.objectContaining({
      surface: 'enterprise-feature',
      name: 'manual_finalization',
      change_kind: 'enterprise-feature-added'
    })])
    expect(findings[0].affected_pages.every((u) => u.startsWith('https://docs.redpanda.com/'))).toBe(true)
    // Exactly one page: the docs-site receiver treats a finding sharing two
    // or more page topics with an open ticket as the same work, so a second
    // page here would merge every gating finding into the first ticket.
    expect(findings[0].affected_pages).toHaveLength(1)
    expect(findings[0].summary).toMatch(/disable-enterprise-features/)
    expect(findings[0].summary).toMatch(/rpk cluster license info/)
    expect(findings[0].summary).toMatch(/enterprise-features\.yml/)
  })

  test('a member line counts only inside the enum', () => {
    // Same shape of line in an unrelated enum of the same header.
    const diff = enumDiff(['     shadow_linking,', '+    something_else,', ' };'], { header: 'enum class other_thing {' })
    expect(detectGatingChanges(diff)).toEqual([])
  })

  test('a format_to case label alone is not a feature change', () => {
    // The member line is the source of truth. A case label moves whenever
    // the formatter is rewritten, so it never counts on its own.
    const diff = [
      `diff --git a/${ENUM_HEADER} b/${ENUM_HEADER}`,
      `--- a/${ENUM_HEADER}`,
      `+++ b/${ENUM_HEADER}`,
      '@@ -64,6 +65,8 @@ inline fmt::iterator format_to(license_required_feature f, fmt::iterator out) {',
      '     case license_required_feature::topic_deletion_disabled:',
      '         return fmt::format_to(out, "topic_deletion_disabled");',
      '+    case license_required_feature::manual_finalization:',
      '+        return fmt::format_to(out, "manual_finalization");',
      '     }',
      ''
    ].join('\n')
    expect(detectGatingChanges(diff)).toEqual([])
  })

  test('rewriting the formatter as a switch reports only real member changes', () => {
    // The shape of v26.1.18-rc3...v26.2.4: operator<< became a format_to
    // switch over every member, and cloud_topics left the enum.
    const cases = ['audit_logging', 'cloud_storage', 'gssapi', 'oidc', 'rbac', 'shadow_linking', 'topic_deletion_disabled']
    const diff = [
      `diff --git a/${ENUM_HEADER} b/${ENUM_HEADER}`,
      `--- a/${ENUM_HEADER}`,
      `+++ b/${ENUM_HEADER}`,
      '@@ -34,11 +33,39 @@ enum class license_required_feature {',
      '     shadow_linking,',
      '-    cloud_topics,',
      '     topic_deletion_disabled,',
      ' };',
      ' ',
      '-std::ostream& operator<<(std::ostream&, license_required_feature);',
      '+inline fmt::iterator format_to(license_required_feature f, fmt::iterator out) {',
      '+    switch (f) {',
      ...cases.flatMap((c) => [`+    case license_required_feature::${c}:`, `+        return fmt::format_to(out, "${c}");`]),
      '+    }',
      '+}',
      ''
    ].join('\n')
    expect(detectGatingChanges(diff).map((f) => [f.change_kind, f.name])).toEqual([['enterprise-feature-removed', 'cloud_topics']])
  })

  test('a removed value is reported as removed', () => {
    const diff = enumDiff(['     shadow_linking,', '-    topic_deletion_disabled,', ' };'])
    expect(detectGatingChanges(diff)).toEqual([expect.objectContaining({
      name: 'topic_deletion_disabled',
      change_kind: 'enterprise-feature-removed'
    })])
  })

  test('a value that only moves within the enum is not reported', () => {
    const diff = enumDiff(['-    shadow_linking,', '     topic_deletion_disabled,', '+    shadow_linking,', ' };'])
    expect(detectGatingChanges(diff)).toEqual([])
  })

  test('the enum closing brace ends the member scan', () => {
    const diff = enumDiff(['     topic_deletion_disabled,', ' };', '+    not_a_member,'])
    expect(detectGatingChanges(diff)).toEqual([])
  })

  test('the same header path in a different directory is ignored', () => {
    const diff = fixture('se-579-enum-added.patch').split(ENUM_HEADER).join(`tests/${ENUM_HEADER}`)
    expect(detectGatingChanges(diff)).toEqual([])
  })
})

describe('detectGatingChanges: Community Edition core limit', () => {
  // The limit is a constant in the enum header, outside the enum, so the
  // weekly registry check and the enum scan never see it change.
  const limitDiff = (hunkLines) => [
    `diff --git a/${ENUM_HEADER} b/${ENUM_HEADER}`,
    `--- a/${ENUM_HEADER}`,
    `+++ b/${ENUM_HEADER}`,
    '@@ -128,6 +128,6 @@ class enterprise_feature_report {',
    ...hunkLines,
    ''
  ].join('\n')
  const kinds = (diff) => detectGatingChanges(diff).map((f) => [f.change_kind, f.name])

  test('a changed limit yields one finding that names the old and new values', () => {
    const findings = detectGatingChanges(limitDiff([
      ' /// shard, summed over every member broker.',
      '-inline constexpr uint32_t community_core_limit = 50;',
      '+inline constexpr uint32_t community_core_limit = 64;'
    ]))
    expect(findings).toEqual([expect.objectContaining({
      surface: 'enterprise-feature',
      name: 'community_core_limit',
      change_kind: 'community-core-limit-changed'
    })])
    expect(findings[0].affected_pages).toHaveLength(1)
    expect(findings[0].summary).toMatch(/changed from 50 to 64/)
    expect(findings[0].summary).toMatch(/cluster_cores_over_limit/)
    expect(findings[0].summary).toMatch(/enterprise-features\.yml/)
  })

  test('the PR that introduced the limit (streaming-enterprise 928) reports the feature and the limit', () => {
    // The shape of the PR: a new enum member and, further down, the constant.
    const diff = [
      `diff --git a/${ENUM_HEADER} b/${ENUM_HEADER}`,
      `--- a/${ENUM_HEADER}`,
      `+++ b/${ENUM_HEADER}`,
      '@@ -37,6 +42,9 @@ enum class license_required_feature {',
      '     manual_finalization,',
      '+    cluster_cores_over_limit,',
      ' };',
      '@@ -116,6 +128,52 @@ class enterprise_feature_report {',
      ' };',
      '+inline constexpr uint32_t community_core_limit = 50;',
      '+uint32_t get_community_core_limit();',
      ''
    ].join('\n')
    const findings = detectGatingChanges(diff)
    expect(findings.map((f) => [f.change_kind, f.name])).toEqual([
      ['enterprise-feature-added', 'cluster_cores_over_limit'],
      ['community-core-limit-changed', 'community_core_limit']
    ])
    expect(findings[1].summary).toMatch(/was set to 50/)
  })

  test('a removed limit is reported, with a prompt to check whether it moved', () => {
    const findings = detectGatingChanges(limitDiff(['-inline constexpr uint32_t community_core_limit = 50;']))
    expect(findings.map((f) => f.change_kind)).toEqual(['community-core-limit-changed'])
    expect(findings[0].summary).toMatch(/\(50\) was removed/)
    expect(findings[0].summary).toMatch(/moved/)
  })

  test('reformatting the declaration without changing the value is not reported', () => {
    expect(kinds(limitDiff([
      '-inline constexpr uint32_t community_core_limit = 50;',
      '+inline constexpr std::uint32_t community_core_limit = 50; // shards'
    ]))).toEqual([])
  })

  test('a use of the name is not a declaration', () => {
    expect(kinds(limitDiff([
      '-        && limit <= community_core_limit,',
      '+        && limit < community_core_limit,',
      '-/// count at or below community_core_limit fails an assertion and aborts the',
      '+/// count below community_core_limit fails an assertion and aborts the'
    ]))).toEqual([])
  })

  test('a limit declared in another file is not read', () => {
    const diff = limitDiff(['-inline constexpr uint32_t community_core_limit = 50;', '+inline constexpr uint32_t community_core_limit = 64;'])
      .split(ENUM_HEADER).join('src/v/features/enterprise_features.cc')
    expect(kinds(diff)).toEqual([])
  })
})

describe('detectGatingChanges: config::enterprise<> wrappers', () => {
  test('the commit that gated features_auto_finalization yields one gate-added finding', () => {
    const findings = detectGatingChanges(fixture('se-property-gate-added.patch'))
    expect(findings).toEqual([expect.objectContaining({
      surface: 'enterprise-property',
      name: 'features_auto_finalization',
      change_kind: 'enterprise-gate-added'
    })])
  })

  test('wrapping an existing declaration in place is a gate added, not a rename', () => {
    const diff = [
      `diff --git a/${CONFIG_HEADER} b/${CONFIG_HEADER}`,
      `--- a/${CONFIG_HEADER}`,
      `+++ b/${CONFIG_HEADER}`,
      '@@ -700,7 +700,7 @@ struct configuration final : public config_store {',
      '     property<bool> features_auto_enable;',
      '-    property<bool> features_auto_finalization;',
      '+    enterprise<property<bool>> features_auto_finalization;',
      '     property<bool> fetch_reads_debounce;',
      ''
    ].join('\n')
    expect(detectGatingChanges(diff).map((f) => [f.change_kind, f.name])).toEqual([['enterprise-gate-added', 'features_auto_finalization']])
  })

  test('unwrapping is a gate removed', () => {
    const diff = [
      `diff --git a/${CONFIG_HEADER} b/${CONFIG_HEADER}`,
      `--- a/${CONFIG_HEADER}`,
      `+++ b/${CONFIG_HEADER}`,
      '@@ -700,7 +700,7 @@ struct configuration final : public config_store {',
      '-    enterprise<property<std::vector<ss::sstring>>> sasl_mechanisms_overrides;',
      '+    property<std::vector<ss::sstring>> sasl_mechanisms_overrides;',
      ''
    ].join('\n')
    expect(detectGatingChanges(diff).map((f) => [f.change_kind, f.name])).toEqual([['enterprise-gate-removed', 'sasl_mechanisms_overrides']])
  })

  test('a wrapped declaration that merely moves is not reported', () => {
    const diff = [
      `diff --git a/${CONFIG_HEADER} b/${CONFIG_HEADER}`,
      `--- a/${CONFIG_HEADER}`,
      `+++ b/${CONFIG_HEADER}`,
      '@@ -700,7 +700,7 @@ struct configuration final : public config_store {',
      '-    enterprise<property<bool>> features_auto_finalization;',
      '     property<bool> fetch_reads_debounce;',
      '+    enterprise<property<bool>> features_auto_finalization;',
      ''
    ].join('\n')
    expect(detectGatingChanges(diff)).toEqual([])
  })

  test('a change to configuration.cc alone (descriptions) is not a gating change', () => {
    const diff = [
      'diff --git a/src/v/config/configuration.cc b/src/v/config/configuration.cc',
      '--- a/src/v/config/configuration.cc',
      '+++ b/src/v/config/configuration.cc',
      '@@ -3910,7 +3910,7 @@ configuration::configuration()',
      '   , features_auto_finalization(',
      '-      "Whether the cluster active logical version is advanced automatically",',
      '+      "Whether the cluster active logical version advances automatically",',
      ''
    ].join('\n')
    expect(detectGatingChanges(diff)).toEqual([])
    expect(detectGatingChanges(diff, { enterpriseNames: ['features_auto_finalization'] })).toEqual([])
  })

  const headerDiff = (hunkLines) => [
    `diff --git a/${CONFIG_HEADER} b/${CONFIG_HEADER}`,
    `--- a/${CONFIG_HEADER}`,
    `+++ b/${CONFIG_HEADER}`,
    '@@ -590,7 +590,8 @@ struct configuration final : public config_store {',
    ...hunkLines,
    ''
  ].join('\n')

  test('a declaration that wraps across lines is read whole', () => {
    // clang-format splits these three in configuration.h at v26.2.4.
    const diff = headerDiff([
      '     property<bool> enable_rack_awareness;',
      '+    enterprise<property<std::vector<config::sasl_mechanisms_override>>>',
      '+      sasl_mechanisms_overrides;',
      '+    enterprise<enum_property<model::partition_autobalancing_mode>>',
      '+      partition_autobalancing_mode;',
      '+    enterprise<',
      '+      enum_property<pandaproxy::schema_registry::schema_id_validation_mode>>',
      '+      enable_schema_id_validation;',
      '     property<bool> core_balancing_on_core_count_change;'
    ])
    expect(detectGatingChanges(diff).map((f) => [f.change_kind, f.name])).toEqual([
      ['enterprise-gate-added', 'enable_schema_id_validation'],
      ['enterprise-gate-added', 'partition_autobalancing_mode'],
      ['enterprise-gate-added', 'sasl_mechanisms_overrides']
    ])
  })

  test('wrapping only the type line of a split declaration is a gate added', () => {
    const diff = headerDiff([
      '-    enum_property<model::partition_autobalancing_mode>',
      '+    enterprise<enum_property<model::partition_autobalancing_mode>>',
      '       partition_autobalancing_mode;',
      '     property<std::chrono::seconds>'
    ])
    expect(detectGatingChanges(diff).map((f) => [f.change_kind, f.name])).toEqual([['enterprise-gate-added', 'partition_autobalancing_mode']])
  })

  test('an unchanged split declaration in the context is not reported', () => {
    const diff = headerDiff([
      '     enterprise<enum_property<model::partition_autobalancing_mode>>',
      '       partition_autobalancing_mode;',
      '-    property<bool> core_balancing_on_core_count_change;',
      '+    property<bool> core_balancing_on_core_count_changes;'
    ])
    expect(detectGatingChanges(diff)).toEqual([])
  })

  test('a declaration never absorbs the comment, access specifier or brace before it', () => {
    const header = [
      'struct configuration final : public config_store {',
      'public:',
      '    // enables rack aware replica assignment',
      '    enterprise<property<bool>> audit_enabled; // gated',
      '    enterprise<',
      '      enum_property<pandaproxy::schema_registry::schema_id_validation_mode>>',
      '      enable_schema_id_validation;',
      '    property<bool> enable_rack_awareness;',
      '};'
    ].join('\n')
    expect(enterprisePropertyNames(header)).toEqual(['audit_enabled', 'enable_schema_id_validation'])
  })

  test('a block comment above a declaration does not hide it', () => {
    const diff = headerDiff([
      '     property<bool> enable_rack_awareness;',
      '+    /* gated */',
      '+    enterprise<property<bool>> new_gated;',
      '+    /*',
      '+     * Gated since 26.3.',
      '+     */',
      '+    enterprise<property<bool>> other_gated;',
      '     property<bool> core_balancing_on_core_count_change;'
    ])
    expect(detectGatingChanges(diff).map((f) => [f.change_kind, f.name])).toEqual([
      ['enterprise-gate-added', 'new_gated'],
      ['enterprise-gate-added', 'other_gated']
    ])
  })

  test('an attribute line above a declaration does not hide it', () => {
    const diff = headerDiff([
      '     property<bool> enable_rack_awareness;',
      '+    [[no_unique_address]]',
      '+    enterprise<property<bool>> new_gated;',
      '     property<bool> core_balancing_on_core_count_change;'
    ])
    expect(detectGatingChanges(diff).map((f) => [f.change_kind, f.name])).toEqual([['enterprise-gate-added', 'new_gated']])
  })

  test('a hunk that starts inside a block comment still reads the declaration after it', () => {
    const diff = headerDiff([
      '      * remainder of a comment that opened above the hunk',
      '      */',
      '+    enterprise<property<bool>> new_gated;',
      '     property<bool> core_balancing_on_core_count_change;'
    ])
    expect(detectGatingChanges(diff).map((f) => [f.change_kind, f.name])).toEqual([['enterprise-gate-added', 'new_gated']])
  })

  test('the enterprise property list sees declarations under block comments and attributes', () => {
    const header = [
      'struct configuration final : public config_store {',
      '    /* single line */',
      '    enterprise<property<bool>> audit_enabled;',
      '    /**',
      '     * Doc block, as configuration.h uses above members.',
      '     */',
      '    enterprise<property<bool>> iceberg_enabled;',
      '    [[no_unique_address]] enterprise<property<bool>> fips_gate;',
      '    /* enterprise<property<bool>> commented_out; */',
      '    property<bool> enable_rack_awareness;',
      '};'
    ].join('\n')
    expect(enterprisePropertyNames(header)).toEqual(['audit_enabled', 'fips_gate', 'iceberg_enabled'])
  })

  test('affected pages use the canonical /streaming/current/ URLs', () => {
    const diff = headerDiff(['+    enterprise<property<bool>> audit_enabled;'])
    const report = buildDocImpact(detectGatingChanges(diff))
    expect(report.findings[0].affected_pages).toEqual(['https://docs.redpanda.com/streaming/current/get-started/licensing/overview/'])
    expect(report.proposed_ticket.body).toMatch('https://docs.redpanda.com/streaming/current/get-started/licensing/disable-enterprise-features/')
    expect(JSON.stringify(report)).not.toMatch('https://docs.redpanda.com/current/')
  })
})

describe('detectGatingChanges: restricted values in configuration.cc', () => {
  const ENTERPRISE = ['audit_enabled', 'http_authentication', 'partition_autobalancing_mode']
  const sourceDiff = (hunkLines) => [
    `diff --git a/${CONFIG_SOURCE} b/${CONFIG_SOURCE}`,
    `--- a/${CONFIG_SOURCE}`,
    `+++ b/${CONFIG_SOURCE}`,
    '@@ -3440,9 +3440,9 @@ configuration::configuration()',
    ...hunkLines,
    ''
  ].join('\n')
  const kinds = (findings) => findings.map((f) => [f.change_kind, f.name])

  test('a changed restricted value is reported', () => {
    const diff = sourceDiff([
      '   , partition_autobalancing_mode(',
      '       *this,',
      '-      model::partition_autobalancing_mode::continuous,',
      '+      model::partition_autobalancing_mode::node_add,',
      '       model::partition_autobalancing_mode::node_add,',
      '       "partition_autobalancing_mode",',
      '       "Mode of partition balancing for a cluster. * `node_add`: partition "'
    ])
    const findings = detectGatingChanges(diff, { enterpriseNames: ENTERPRISE })
    expect(kinds(findings)).toEqual([['enterprise-restricted-value-changed', 'partition_autobalancing_mode']])
    expect(findings[0].affected_pages).toHaveLength(1)
  })

  test('a hunk that starts after *this still ties the change to its name literal', () => {
    const diff = sourceDiff([
      '-      true, /* restricted values */',
      '+      false, /* restricted values */',
      '       "audit_enabled",',
      '       "Enables or disables audit logging. When you set this to true, Redpanda "'
    ])
    expect(kinds(detectGatingChanges(diff, { enterpriseNames: ENTERPRISE }))).toEqual([['enterprise-restricted-value-changed', 'audit_enabled']])
  })

  test('a restricted string value is not mistaken for the name', () => {
    const diff = sourceDiff([
      '   , http_authentication(',
      '       *this,',
      '-      "OIDC",',
      '+      "oidc",',
      '       "http_authentication",',
      '       "A list of supported HTTP authentication mechanisms.",'
    ])
    expect(kinds(detectGatingChanges(diff, { enterpriseNames: ENTERPRISE }))).toEqual([['enterprise-restricted-value-changed', 'http_authentication']])
  })

  test('a description or default change after the name literal is not a restricted-value change', () => {
    const diff = sourceDiff([
      '   , audit_enabled(',
      '       *this,',
      '       true, /* restricted values */',
      '       "audit_enabled",',
      '-      "Enables or disables audit logging.",',
      '+      "Turns audit logging on or off.",',
      '       meta{.needs_restart = needs_restart::no, .visibility = visibility::user},',
      '-      false)',
      '+      true)'
    ])
    expect(detectGatingChanges(diff, { enterpriseNames: ENTERPRISE })).toEqual([])
  })

  test('a property that is not enterprise<> is never reported', () => {
    const diff = sourceDiff([
      '   , enable_rack_awareness(',
      '       *this,',
      '-      "enable_rack_awareness",',
      '+      "enable_rack_aware",',
      '       "Enable rack-aware replica assignment.",'
    ])
    expect(detectGatingChanges(diff, { enterpriseNames: ENTERPRISE })).toEqual([])
  })

  test('without the enterprise property list, configuration.cc is not checked', () => {
    const diff = sourceDiff([
      '   , audit_enabled(',
      '       *this,',
      '-      true,',
      '+      false,',
      '       "audit_enabled",'
    ])
    expect(detectGatingChanges(diff)).toEqual([])
  })

  test('a property gated in the same PR is reported once, as a gate added', () => {
    const diff = [
      `diff --git a/${CONFIG_HEADER} b/${CONFIG_HEADER}`,
      `--- a/${CONFIG_HEADER}`,
      `+++ b/${CONFIG_HEADER}`,
      '@@ -380,7 +380,7 @@ struct configuration final : public config_store {',
      '-    property<bool> audit_enabled;',
      '+    enterprise<property<bool>> audit_enabled;',
      sourceDiff([
        '   , audit_enabled(',
        '       *this,',
        '+      true, /* restricted values */',
        '       "audit_enabled",'
      ])
    ].join('\n')
    expect(kinds(detectGatingChanges(diff, { enterpriseNames: ENTERPRISE }))).toEqual([['enterprise-gate-added', 'audit_enabled']])
  })
})

describe('buildDocImpact', () => {
  test('nothing to report is null, so the caller writes no file', () => {
    expect(buildDocImpact([])).toBeNull()
    expect(buildDocImpact(undefined)).toBeNull()
  })

  test('the report has the shape the dispatch step validates', () => {
    const report = buildDocImpact(detectGatingChanges(fixture('se-579-enum-added.patch')))
    expect(report.findings).toHaveLength(1)
    expect(typeof report.proposed_ticket.title).toBe('string')
    expect(typeof report.proposed_ticket.body).toBe('string')
    expect(report.proposed_ticket.title).toMatch(/manual_finalization/)
    // Jira renders only backticks, "- " bullets and bare URLs.
    expect(report.proposed_ticket.body).not.toMatch(/\[[^\]]+\]\(https?:/)
    expect(report.proposed_ticket.body).toMatch(/^- manual_finalization \(enterprise-feature-added\)/m)
  })

  test('findings are capped at ten, matching the dispatch schema', () => {
    const many = Array.from({ length: 12 }, (_, i) => ({
      surface: 'enterprise-feature', name: `f${i}`, change_kind: 'enterprise-feature-added', affected_pages: [], summary: 's'
    }))
    expect(buildDocImpact(many).findings).toHaveLength(10)
  })

  test('the ticket names only the findings it carries and counts the rest', () => {
    // The receiver dedupes on finding names, so a ticket that names a change
    // the findings leave out can never be matched to an open ticket.
    const many = Array.from({ length: 12 }, (_, i) => ({
      surface: 'enterprise-feature', name: `feat_${i}`, change_kind: 'enterprise-feature-added', affected_pages: [], summary: 's'
    }))
    const { proposed_ticket: t } = buildDocImpact(many)
    for (const dropped of ['feat_10', 'feat_11']) {
      expect(t.title).not.toContain(dropped)
      expect(t.body).not.toContain(dropped)
    }
    expect(t.title).toMatch(/feat_9 and 2 more$/)
    expect(t.body).toMatch(/^- 2 more gating change\(s\) are not listed here/m)
  })
})

describe('detectGatingChanges: edge cases from review', () => {
  const { splitFiles } = require('../../../tools/enterprise-features/detect-gating-changes')
  const headerDiff = (hunkLines) => [
    `diff --git a/${CONFIG_HEADER} b/${CONFIG_HEADER}`,
    `--- a/${CONFIG_HEADER}`,
    `+++ b/${CONFIG_HEADER}`,
    '@@ -700,7 +700,7 @@ struct configuration final : public config_store {',
    ...hunkLines,
    ''
  ].join('\n')

  test('an enum member with an explicit value is detected', () => {
    const diff = enumDiff(['     core_balancing_continuous = 11,', '+    manual_finalization = 12,', ' };'])
    expect(detectGatingChanges(diff).map((f) => [f.change_kind, f.name])).toEqual([['enterprise-feature-added', 'manual_finalization']])
  })

  test('a hunk line that starts with --- or +++ is content, not a file header', () => {
    const diff = [
      `diff --git a/${CONFIG_SOURCE} b/${CONFIG_SOURCE}`,
      `--- a/${CONFIG_SOURCE}`,
      `+++ b/${CONFIG_SOURCE}`,
      '@@ -1,3 +1,3 @@',
      '---x;',
      '+++x;',
      ''
    ].join('\n')
    expect(splitFiles(diff)[0].lines).toEqual(['@@ -1,3 +1,3 @@', '---x;', '+++x;', ''])
  })

  test('a restricted value changed on a one-line initializer is reported', () => {
    const diff = [
      `diff --git a/${CONFIG_SOURCE} b/${CONFIG_SOURCE}`,
      `--- a/${CONFIG_SOURCE}`,
      `+++ b/${CONFIG_SOURCE}`,
      '@@ -3440,4 +3440,4 @@ configuration::configuration()',
      '   , audit_enabled(',
      '-      *this, false, "audit_enabled",',
      '+      *this, true, "audit_enabled",',
      '       "Enables or disables audit logging on ALL nodes of the cluster.",',
      ''
    ].join('\n')
    expect(detectGatingChanges(diff, { enterpriseNames: ['audit_enabled'] }).map((f) => [f.change_kind, f.name]))
      .toEqual([['enterprise-restricted-value-changed', 'audit_enabled']])
  })

  test('a wrapped property deleted outright is a removal, not an ungating', () => {
    const diff = headerDiff([
      '     property<bool> features_auto_enable;',
      '-    enterprise<property<bool>> features_auto_finalization;',
      '     property<bool> fetch_reads_debounce;'
    ])
    const findings = detectGatingChanges(diff)
    expect(findings.map((f) => [f.change_kind, f.name])).toEqual([['enterprise-property-removed', 'features_auto_finalization']])
    expect(findings[0].summary).toMatch(/no longer exists/)
  })

  test('a wrapped property that moves and loses its wrapper is still an ungating', () => {
    const diff = [
      `diff --git a/${CONFIG_HEADER} b/${CONFIG_HEADER}`,
      `--- a/${CONFIG_HEADER}`,
      `+++ b/${CONFIG_HEADER}`,
      '@@ -700,3 +700,2 @@ struct configuration final : public config_store {',
      '-    enterprise<property<bool>> features_auto_finalization;',
      '     property<bool> fetch_reads_debounce;',
      '@@ -900,2 +899,3 @@ struct configuration final : public config_store {',
      '     property<bool> zzz;',
      '+    property<bool> features_auto_finalization;',
      ''
    ].join('\n')
    expect(detectGatingChanges(diff).map((f) => [f.change_kind, f.name])).toEqual([['enterprise-gate-removed', 'features_auto_finalization']])
  })
})

describe('withoutSent', () => {
  const { withoutSent } = require('../../../tools/enterprise-features/detect-gating-changes')
  const f = (name, kind = 'enterprise-feature-added') => ({ surface: 'enterprise-feature', name, change_kind: kind, affected_pages: [], summary: 's' })

  test('the ticket is rebuilt from the findings not yet sent', () => {
    // Push 1 sent manual_finalization; push 2 adds new_feature.
    const report = buildDocImpact(withoutSent([f('manual_finalization'), f('new_feature')], 'manual_finalization enterprise-feature-added\n'))
    expect(report.findings.map((x) => x.name)).toEqual(['new_feature'])
    expect(report.proposed_ticket.title).toBe('Update enterprise feature docs for new_feature')
    expect(report.proposed_ticket.body).not.toMatch(/manual_finalization/)
  })

  test('the key is name and change kind, so a second change to a sent name still goes out', () => {
    const left = withoutSent([f('audit_enabled', 'enterprise-gate-added'), f('audit_enabled', 'enterprise-restricted-value-changed')], 'audit_enabled enterprise-gate-added\n')
    expect(left.map((x) => x.change_kind)).toEqual(['enterprise-restricted-value-changed'])
  })

  test('sent findings are filtered before the cap, so an eleventh still goes out', () => {
    const many = Array.from({ length: 11 }, (_, i) => f(`f${i}`))
    const sent = many.slice(0, 10).map((x) => `${x.name} ${x.change_kind}`).join('\n')
    const report = buildDocImpact(withoutSent(many, sent))
    expect(report.findings.map((x) => x.name)).toEqual(['f10'])
    expect(report.proposed_ticket.title).not.toMatch(/more$/)
  })

  test('an empty or missing state keeps every finding', () => {
    expect(withoutSent([f('a')], '')).toHaveLength(1)
    expect(withoutSent([f('a')], undefined)).toHaveLength(1)
  })
})

describe('detectGatingChanges: inline license checks', () => {
  const fileDiff = (path, hunkLines) => [
    `diff --git a/${path} b/${path}`,
    'index 1111111..2222222 100644',
    `--- a/${path}`,
    `+++ b/${path}`,
    '@@ -46,6 +46,8 @@ cluster_service_impl::list_kafka_connections(',
    ...hunkLines,
    ''
  ].join('\n')
  const kinds = (diff) => detectGatingChanges(diff).map((f) => [f.change_kind, f.name])
  const SERVICE = 'src/v/redpanda/admin/services/cluster.cc'

  test('the check that gated ListKafkaConnections (community issue 399) is reported', () => {
    const findings = detectGatingChanges(fileDiff(SERVICE, [
      '     vlog(brlog.trace, "list_kafka_connections: {}", req);',
      '+',
      '+    utils::check_license(_feature_table.local());',
      ' ',
      '     auto& kcs = _kafka_connections_service.local();'
    ]))
    expect(findings).toEqual([expect.objectContaining({
      surface: 'enterprise-feature',
      name: SERVICE,
      change_kind: 'inline-license-check-added'
    })])
    expect(findings[0].affected_pages).toHaveLength(1)
    expect(findings[0].summary).toMatch(/an inline license check/)
    expect(findings[0].summary).toMatch(/enterprise-features\.yml/)
  })

  test('a should_sanction() condition is a check too', () => {
    expect(kinds(fileDiff('src/v/cluster/topics_frontend.cc', [
      '+    if (_features.local().should_sanction()) {'
    ]))).toEqual([['inline-license-check-added', 'src/v/cluster/topics_frontend.cc']])
  })

  test('the British spelling check_licence is a check too', () => {
    expect(kinds(fileDiff(SERVICE, [
      '+    check_licence(rq);'
    ]))).toEqual([['inline-license-check-added', SERVICE]])
    expect(kinds(fileDiff(SERVICE, [
      '+void check_licence(const request_t& rq) {'
    ]))).toEqual([])
  })

  test('a removed check is reported', () => {
    const findings = detectGatingChanges(fileDiff(SERVICE, ['-    utils::check_license(_feature_table.local());']))
    expect(findings.map((f) => f.change_kind)).toEqual(['inline-license-check-removed'])
    expect(findings[0].summary).toMatch(/only moved/)
  })

  test('a check that moves or is reformatted within a file is not reported', () => {
    expect(kinds(fileDiff(SERVICE, [
      '-    utils::check_license(_feature_table.local());',
      '     auto& kcs = _kafka_connections_service.local();',
      '+    utils::check_license(',
      '+      _feature_table.local());'
    ]))).toEqual([])
  })

  test('several added checks in one file are one finding that counts them', () => {
    const findings = detectGatingChanges(fileDiff('src/v/redpanda/admin/security.cc', [
      '+          check_license(features::enterprise_error_message::acl_with_rbac());',
      '+          check_license(features::enterprise_error_message::acl_with_rbac());'
    ]))
    expect(findings).toHaveLength(1)
    expect(findings[0].summary).toMatch(/2 inline license checks/)
  })

  test('counts every call on a line, so a removed call beside a kept one is reported', () => {
    const removed = detectGatingChanges(fileDiff(SERVICE, [
      '-    check_license(a); check_license(b);',
      '+    check_license(a);'
    ]))
    expect(removed).toHaveLength(1)
    expect(removed[0].change_kind).toBe('inline-license-check-removed')
    const reformatted = detectGatingChanges(fileDiff(SERVICE, [
      '-    check_license(a); check_license(b);',
      '+    check_license(a);',
      '+    check_license(b);'
    ]))
    expect(reformatted).toEqual([])
  })

  test('declarations, definitions and comments are not checks', () => {
    expect(kinds(fileDiff('src/v/redpanda/admin/services/utils.cc', [
      '+void check_license(const features::feature_table& ft) {',
      '+    // check_license(ft) throws when the license is missing'
    ]))).toEqual([])
    expect(kinds(fileDiff('src/v/features/feature_table.cc', [
      '+bool feature_table::should_sanction() const {'
    ]))).toEqual([])
    expect(kinds(fileDiff('src/v/redpanda/admin/server.h', [
      '+    void check_license(const ss::sstring& msg) const;'
    ]))).toEqual([])
  })

  test('a declaration behind an attribute or specifier is not a check', () => {
    expect(kinds(fileDiff('src/v/features/feature_table.h', [
      '+    [[nodiscard]] bool should_sanction() const;',
      '+    constexpr bool should_sanction() const;',
      '+    friend void check_license(const feature_table& ft);'
    ]))).toEqual([])
  })

  test('a trailing comment that names the function is not a check', () => {
    expect(kinds(fileDiff(SERVICE, [
      '+    int x = 1; // check_license(ft) is done by the caller'
    ]))).toEqual([])
    expect(kinds(fileDiff(SERVICE, [
      '+    utils::check_license(_feature_table.local()); // throws without a license'
    ]))).toEqual([['inline-license-check-added', SERVICE]])
  })

  test('tests and files outside src/v are not read', () => {
    const line = ['+    utils::check_license(_feature_table.local());']
    expect(kinds(fileDiff('src/v/redpanda/admin/tests/cluster_test.cc', line))).toEqual([])
    expect(kinds(fileDiff('src/v/cluster/tests/license_fixture.h', line))).toEqual([])
    expect(kinds(fileDiff('src/v/features/feature_table_test.cc', line))).toEqual([])
    expect(kinds(fileDiff('src/go/rpk/pkg/cli/cluster/license.go', line))).toEqual([])
    expect(kinds(fileDiff('tests/rptest/tests/license_test.py', line))).toEqual([])
  })
})

describe('detectGatingChanges: cluster properties grouped into several files', () => {
  const fileDiff = (path, hunkLines) => [
    `diff --git a/${path} b/${path}`,
    `--- a/${path}`,
    `+++ b/${path}`,
    '@@ -10,6 +10,6 @@',
    ...hunkLines,
    ''
  ].join('\n')
  const initializer = (sign, store, restricted) => [
    '  , audit_enabled(', `      ${store},`, `      ${restricted},`, '      "audit_enabled",', '      "Enable audit logging.",'
  ].map((l) => sign + l)
  const kinds = (diff) => detectGatingChanges(diff, { enterpriseNames: ['audit_enabled'] }).map((f) => [f.change_kind, f.name])

  test('a wrapper added in a group header is reported with its file', () => {
    const findings = detectGatingChanges(fileDiff('src/v/config/security_config.h', [
      '-    property<bool> audit_enabled;', '+    enterprise<property<bool>> audit_enabled;'
    ]))
    expect(findings).toEqual([expect.objectContaining({ name: 'audit_enabled', change_kind: 'enterprise-gate-added' })])
    expect(findings[0].summary).toContain('src/v/config/security_config.h')
  })

  test('a restricted value changed in a group source is reported', () => {
    expect(kinds(fileDiff('src/v/config/security_config.cc', [
      '   , audit_enabled(', '       store,', '-      true,', '+      false,', '       "audit_enabled",'
    ]))).toEqual([['enterprise-restricted-value-changed', 'audit_enabled']])
  })

  test('a property that moves to another file is not reported', () => {
    expect(kinds([
      fileDiff('src/v/config/configuration.h', ['-    enterprise<property<bool>> audit_enabled;']),
      fileDiff('src/v/config/configuration.cc', initializer('-', '*this', 'true')),
      fileDiff('src/v/config/security_config.h', ['+    enterprise<property<bool>> audit_enabled;']),
      fileDiff('src/v/config/security_config.cc', initializer('+', 'store', 'true'))
    ].join(''))).toEqual([])
  })

  test('a restricted value that changes in a move is reported', () => {
    expect(kinds([
      fileDiff('src/v/config/configuration.cc', initializer('-', '*this', 'true')),
      fileDiff('src/v/config/security_config.cc', initializer('+', 'store', 'false'))
    ].join(''))).toEqual([['enterprise-restricted-value-changed', 'audit_enabled']])
  })

  test('node_config is not a cluster config file', () => {
    expect(kinds(fileDiff('src/v/config/node_config.h', ['+    enterprise<property<bool>> audit_enabled;']))).toEqual([])
  })
})
