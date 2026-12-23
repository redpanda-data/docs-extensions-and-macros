'use strict'

const fs = require('fs')
const os = require('os')
const path = require('path')
const { validateFile } = require('../../../tools/rpk-docs/validate-output')

describe('validate-output block-language rule', () => {
  test('warns on sample output tagged bash, as override content in rpk cluster config status has it', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rpk-validate-'))
    const file = path.join(dir, 'page.adoc')
    fs.writeFileSync(file, '= rpk cluster config status\n\nText.\n\n[,bash,role=no-copy]\n----\nOPERATION-ID          STATUS   STARTED\n----\n\n[,bash]\n----\nrpk cluster config status\n----\n')
    try {
      const result = validateFile(file, { onlyRules: ['block-language'] })
      expect(result.errors).toEqual([])
      expect(result.warnings).toEqual([{
        rule: 'block-language',
        line: 5,
        message: '[,bash] block does not start with a command: "OPERATION-ID          STATUS   STARTED". Tag it [,text] (or make it a table) if it is not code in that language.'
      }])
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
