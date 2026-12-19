'use strict'

/**
 * Decides whether an index record that this build did not produce is stale.
 *
 * This extension writes every `Doc`, `Lab` and `Solution` record, so one that
 * the build no longer produces points at a page that is gone. Records of other types, such
 * as `API Endpoint`, `Video` and `Blog`, belong to other indexers and stay.
 *
 * @param {{type?: string}} obj A record from the Algolia index.
 * @returns {boolean}
 */
function isStaleRecord (obj) {
  return !obj.type || obj.type === 'Doc' || obj.type === 'Lab' || obj.type === 'Solution'
}

module.exports = { isStaleRecord }
