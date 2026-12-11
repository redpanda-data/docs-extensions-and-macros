'use strict'

const { retryWithBackoff, isRetryableGitHubError } = require('./retry-util')

// How many of the most recent releases to read. Connect publishes patches to
// older release lines alongside new releases, so the highest version is not
// always the newest release, but it is always among the newest hundred.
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
module.exports = async (github, owner, repo, logger = null) => {
  const semver = require('semver')

  return retryWithBackoff(
    async () => {
      const { data } = await github.rest.repos.listReleases({ owner, repo, per_page: RELEASE_PAGE_SIZE, page: 1 })
      const stable = (Array.isArray(data) ? data : [])
        .filter((release) => release && !release.draft && !release.prerelease && typeof release.tag_name === 'string')
        .map((release) => ({ tag: release.tag_name, version: semver.valid(release.tag_name.replace(/^v/, '')) }))
        .filter(({ version }) => version && !semver.prerelease(version))
        .sort((a, b) => semver.rcompare(a.version, b.version))
      return stable.length ? stable[0].tag : null
    },
    {
      maxRetries: 3,
      initialDelay: 1000,
      shouldRetry: isRetryableGitHubError,
      operationName: `Fetch the highest Redpanda Connect release from ${owner}/${repo}`
    },
    logger
  ).catch((error) => {
    if (logger) {
      logger.error(error)
    } else {
      console.error(error)
    }
    return null
  })
}

module.exports.RELEASE_PAGE_SIZE = RELEASE_PAGE_SIZE
