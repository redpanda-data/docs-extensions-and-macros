'use strict'

/**
 * How far the rpk corpus fixture (__tests__/docs-data/rpk-snapshot.json) is
 * behind the newest snapshot in redpanda-data/docs. The corpus test is only
 * as good as the help text it runs on, so the scheduled live check fails
 * when the fixture falls more than one release behind: one rpk release, or
 * one minor version of a plugin.
 */

const semver = require('semver')

// rpk-v26.3.1.json and rpk-v26.3.1-rc7.json, not rpk-vdev.json or rpk-vlocal.json.
const SNAPSHOT_NAME = /^rpk-v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\.json$/

function snapshotVersions(names) {
  return names
    .map(name => ({ name, m: name.match(SNAPSHOT_NAME) }))
    .filter(x => x.m && semver.valid(x.m[1]))
    .map(x => ({ name: x.name, version: x.m[1] }))
    .sort((a, b) => semver.compare(a.version, b.version))
}

/** The newest rpk-v*.json in a docs-data listing, release candidates included. */
function latestSnapshotName(names) {
  const versions = snapshotVersions(names)
  return versions.length ? versions[versions.length - 1].name : null
}

const clean = (v) => semver.valid(semver.coerce(String(v || '').replace(/^v/, ''), { includePrerelease: false }))

/**
 * One release behind: the live version is the fixture's, or the next patch,
 * minor, or major version after it.
 */
function withinOneRelease(fixtureVersion, liveVersion) {
  const f = clean(fixtureVersion)
  const l = clean(liveVersion)
  if (!f || !l) return false
  if (semver.gte(f, l)) return true
  return ['patch', 'minor', 'major'].some(step => semver.inc(f, step) === l)
}

/**
 * A plugin's lag is counted in minor versions. Its patch releases skip
 * numbers and reach docs main days apart (rpk ai went 0.2.137, 0.2.139,
 * 0.2.141 in a week), so counting them would fail the check after every
 * plugin update.
 */
function pluginWithinOneRelease(fixtureVersion, liveVersion) {
  const minorOf = (v) => {
    const c = clean(v)
    return c ? `${semver.major(c)}.${semver.minor(c)}.0` : null
  }
  return withinOneRelease(minorOf(fixtureVersion), minorOf(liveVersion))
}

/**
 * @param {Object} fixture - The corpus fixture (rpk_version, plugin_versions)
 * @param {Object} live - The newest docs snapshot (rpk_version, plugin_versions)
 * @param {string[]} [names] - The docs-data file names, to count rpk releases between the two
 * @returns {string[]} One line per way the fixture is more than one release behind
 */
function fixtureLag(fixture, live, names = []) {
  const problems = []
  const fixtureRpk = clean(fixture.rpk_version)
  const released = snapshotVersions(names)
    .filter(v => !semver.prerelease(v.version) && fixtureRpk && semver.gt(v.version, fixtureRpk))
  if (released.length > 1) {
    problems.push(`rpk ${fixture.rpk_version} is ${released.length} releases behind docs main (${released.map(v => v.version).join(', ')})`)
  } else if (!names.length && !withinOneRelease(fixture.rpk_version, live.rpk_version)) {
    problems.push(`rpk ${fixture.rpk_version} is more than one release behind docs main (${live.rpk_version})`)
  }
  for (const [plugin, version] of Object.entries(live.plugin_versions || {})) {
    const had = (fixture.plugin_versions || {})[plugin]
    if (!had) {
      problems.push(`rpk ${plugin} ${version} is on docs main but not in the fixture`)
    } else if (!pluginWithinOneRelease(had, version)) {
      problems.push(`rpk ${plugin} ${had} is more than one minor release behind docs main (${version})`)
    }
  }
  return problems
}

module.exports = { fixtureLag, latestSnapshotName, withinOneRelease }
