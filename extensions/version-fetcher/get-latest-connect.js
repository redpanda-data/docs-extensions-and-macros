'use strict'

// How many of the most recent releases to read. Connect publishes patches to
// older release lines alongside new releases, so the highest version is not
// always the newest release. This assumes the highest stable release is among
// the newest hundred listed, drafts included when the token can see them.
const RELEASE_PAGE_SIZE = 100

// The tag of the highest stable Redpanda Connect release (vX.Y.Z), or null
// when the lookup fails or no stable release is listed.
//
// This deliberately ignores GitHub's "Latest" flag. GitHub marks whichever
// release was published last as Latest, so a patch to an older line takes the
// flag: on 2026-12-11, v4.115.6 was marked Latest over v4.123.0, and every
// docs build failed because v4.115.6 had no docs asset (DOC-2929). Every caller
// wants the highest version: the docs asset, the latest-connect-version
// attribute, update-connect-version, and check-sources.
//
// No retry here. The build-time callers (modify-connect-tag-playbook.js through
// connect-github.js, and set-latest-version.js) retry transient failures
// through @octokit/plugin-retry. connect-github.js deliberately does not retry
// rate limits, so a rate-limited build falls back to git tags at once. The CLI
// callers (update-connect-version and check-sources) do not retry: on failure
// this returns null, and they handle that.
module.exports = async (github, owner, repo, logger = null) => {
  const semver = require('semver')

  try {
    const { data } = await github.rest.repos.listReleases({ owner, repo, per_page: RELEASE_PAGE_SIZE, page: 1 })
    const stable = (Array.isArray(data) ? data : [])
      .filter((release) => release && !release.draft && !release.prerelease && typeof release.tag_name === 'string')
      .map((release) => ({ tag: release.tag_name, version: semver.valid(release.tag_name.replace(/^v/, '')) }))
      .filter(({ version }) => version && !semver.prerelease(version))
      .sort((a, b) => semver.rcompare(a.version, b.version))
    return stable.length ? stable[0].tag : null
  } catch (error) {
    if (logger) {
      logger.error(error)
    } else {
      console.error(error)
    }
    return null
  }
}

module.exports.RELEASE_PAGE_SIZE = RELEASE_PAGE_SIZE
