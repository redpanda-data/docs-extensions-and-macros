'use strict'

const { isStaleRecord } = require('../../extensions/algolia-indexer/stale-records')

describe('algolia-indexer stale records', () => {
  it.each([
    ['a docs page', { type: 'Doc', objectID: '/streaming/24.3/get-started/' }],
    ['a docs page with /api/ in its URL', { type: 'Doc', objectID: '/redpanda-cloud/manage/api/cloud-api-overview/' }],
    ['an old API page indexed as a doc', { type: 'Doc', objectID: '/api/pandaproxy-rest/' }],
    ['a lab', { type: 'Lab', objectID: '/labs/docker-compose/single-broker/' }],
    ['an interactive lab', { type: 'Lab', interactive: true, objectID: 'https://play.instruqt.com/redpanda/invite/abc' }],
    ['a solution', { type: 'Solution', objectID: '/solutions/cdc-to-lakehouse/' }],
    ['a record with no type', { objectID: '/old/' }],
  ])('deletes %s that the build no longer produces', (_name, record) => {
    expect(isStaleRecord(record)).toBe(true)
  })

  it.each([
    ['API', '/api/doc/admin'],
    ['API Group', '/api/doc/admin/group/endpoint-brokers'],
    ['API Endpoint', '/api/doc/admin/operation/operation-get_brokers'],
    ['Video', 'https://www.youtube.com/watch?v=abc'],
    ['Blog', 'https://www.redpanda.com/blog/abc'],
  ])('keeps %s records, which other indexers own', (type, objectID) => {
    expect(isStaleRecord({ type, objectID })).toBe(false)
  })
})
