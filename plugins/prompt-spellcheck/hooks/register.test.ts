import type { On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'

import { addToGlossary, applyAlways, glossaryRules, parseGlossary, removeFromGlossary } from './glossary'
import { describeChanges, parseFixed, shouldCheck } from './register'

const typed = (text: string) => ({ text, origin: { kind: 'composer' as const }, wait: false })

// The model is stood in for by a model.complete hook beneath the plugin: no real API call.
function fakeModel(on: On, reply: string) {
  const asked: string[] = []
  on('model.complete', async (_$, e) => {
    asked.push(e.prompt)
    const usage = { input_tokens: 1, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 }
    return { value: { isAnswered: true, text: reply, usage } }
  })
  return asked
}

function captureSubmit(on: On) {
  const seen: string[] = []
  on('prompt.submit', async (_$, e) => {
    seen.push(e.text)
    return { text: e.text }
  })
  return seen
}

test('rewrites a typed prompt with the corrected text', async ($, on) => {
  const asked = fakeModel(on, '<fixed>look up claude code mods</fixed>')
  const seen = captureSubmit(on)
  mock.store(on)

  await $.prompt.submit(typed('look uo claude code mods'))

  expect(asked.length).toBe(1)
  expect(seen).toEqual(['look up claude code mods'])
})

test('passes the prompt through when the model answers instead of fixing', async ($, on) => {
  const asked = fakeModel(on, '<fixed>Sure! Here is a long explanation of Claude Code mods and how they work.</fixed>')
  const seen = captureSubmit(on)
  mock.store(on)

  await $.prompt.submit(typed('look uo mods'))

  expect(asked.length).toBe(1)
  expect(seen).toEqual(['look uo mods'])
})

test('skips slash commands, code fences and non-human prompts without calling the model', async ($, on) => {
  const asked = fakeModel(on, '<fixed>x</fixed>')
  captureSubmit(on)
  mock.store(on)

  await $.prompt.submit(typed('/spellcheck off'))
  await $.prompt.submit(typed('fix this ```py\nprnt(1)\n```'))
  await $.prompt.submit({ ...typed('task finsihed ok'), origin: { kind: 'task-notification' } })

  expect(asked.length).toBe(0)
})

test('/spellcheck off stops the check', async ($, on) => {
  const asked = fakeModel(on, '<fixed>look up claude code mods</fixed>')
  const seen = captureSubmit(on)
  mock.store(on)

  const off = await $.command.run({
    command: 'spellcheck',
    args: 'off',
    origin: { kind: 'composer' },
    presentation: { isFullscreen: false, columns: 120 },
  })
  expect(off.text).toBe('Spellcheck off.')
  await $.prompt.submit(typed('look uo claude code mods'))

  expect(asked.length).toBe(0)
  expect(seen).toEqual(['look uo claude code mods'])
})

test('helpers', () => {
  expect(shouldCheck('hi')).toBe(false)
  expect(shouldCheck('!ls -la')).toBe(false)
  expect(shouldCheck('make a mod')).toBe(true)
  expect(parseFixed('teh cat', 'no tags')).toBe(null)
  expect(parseFixed('teh cat', '<fixed>the cat</fixed>')).toBe('the cat')
  expect(describeChanges('look uo woth', 'look up with')).toBe('uo→up, woth→with')
})

const GLOSSARY = `# Voice glossary

## Always

- Jira: giro, local jail
- pay run: pay rent
- Quill: kwil
- qpass: kwil pass

## Depends

- Jira: gear (when it means tickets)
`

const swap = (text: string) => applyAlways(text, parseGlossary(GLOSSARY)).text

test('always forms: whole words, longest first, suffix kept', () => {
  expect(swap('open Giro and kwil pass it')).toBe('open Jira and qpass it')
  expect(swap("Kwil's two pay rents.")).toBe("Quill's two pay runs.")
  expect(swap('giroscope, src/giro/a.py, giro.py, `giro` and --giro')).toBe('giroscope, src/giro/a.py, giro.py, `giro` and --giro')
  expect(applyAlways('nothing here', []).swaps).toEqual([])
})

test('depends forms are named to the model only when the text holds them', () => {
  const entries = parseGlossary(GLOSSARY)
  expect(glossaryRules('pull the gear ticket', entries)).toContain('"gear" may be a mishearing of "Jira" (when it means tickets)')
  const plain = glossaryRules('pull the ticket', entries)
  expect(plain).not.toContain('mishearing')
  expect(plain).toContain('Never change them: Jira, pay run, Quill, qpass')
})

test('adding and removing entries', () => {
  const added = addToGlossary(GLOSSARY, { heard: 'jiro', right: 'Jira', isAlways: true })
  expect(added.markdown).toContain('- Jira: giro, local jail, jiro\n')
  const hinted = addToGlossary(GLOSSARY, { heard: 'general', right: 'Zorvath', isAlways: false, hint: 'a person' })
  expect(hinted.markdown).toContain('- Jira: gear (when it means tickets)\n- Zorvath: general (a person)\n')
  expect(addToGlossary(GLOSSARY, { heard: 'k', right: 'Quill', isAlways: true }).message).toContain('only when the sentence fits')
  expect(addToGlossary(GLOSSARY, { heard: 'giro', right: 'Euro', isAlways: true }).isChanged).toBe(false)
  expect(addToGlossary(GLOSSARY, { heard: 'Quill', right: 'chat', isAlways: true }).isChanged).toBe(false)
  expect(addToGlossary('# Empty\n', { heard: 'giro', right: 'Jira', isAlways: true }).markdown).toContain('## Always\n\n- Jira: giro\n')
  expect(removeFromGlossary(GLOSSARY, 'GIRO').markdown).toContain('- Jira: local jail\n')
  expect(removeFromGlossary(GLOSSARY, 'pay rent').markdown).not.toContain('pay run')
  expect(removeFromGlossary(GLOSSARY, 'nope').isChanged).toBe(false)
})

// One glossary two folders above the project root, behind a link.
function fakeProject(on: On, conflicts = 0) {
  const file = { text: GLOSSARY, version: 1, misses: conflicts }
  on('ui.toast', async () => ({ value: undefined }))
  on('session.root', async () => ({ value: '/work/repo/sub' }))
  on('fs.stat', async (_$, e) => {
    if (e.path !== '/work/repo/.claude/voice-glossary.md' && e.path !== '/work/repo/docs/glossary.md') throw new Error('ENOENT')
    return { value: { kind: 'file' as const, size: 1, mtimeMs: 1, isLink: false, realPath: '/work/repo/docs/glossary.md', version: file.version } }
  })
  on('fs.read', async () => ({ value: file.text }))
  on('fs.write', async (_$, e) => {
    if (e.path !== '/work/repo/docs/glossary.md') throw new Error('wrote through the link')
    if (file.misses > 0) {
      file.misses--
      file.version++
      return { value: { isSet: false, version: file.version } }
    }
    file.text = e.text
    file.version++
    return { value: { isSet: true, version: file.version } }
  })
  return file
}

test('a dictated prompt reaches the session corrected, with the original beside it', async ($, on) => {
  fakeProject(on)
  const asked = fakeModel(on, 'no tags, so the reply is unusable')
  mock.store(on)
  const seen: { text: string; context?: readonly string[] }[] = []
  on('prompt.submit', async (_$, e) => {
    seen.push({ text: e.text, context: e.context })
    return { text: e.text }
  })

  await $.prompt.submit(typed('send kwil the giro link'))

  expect(asked[0]).toContain('send Quill the Jira link')
  expect(seen[0]!.text).toBe('send Quill the Jira link')
  expect(seen[0]!.context?.[0]).toContain('"send kwil the giro link"')
})

test('/spellcheck add and remove edit the file, retrying when another session wrote first', async ($, on) => {
  const file = fakeProject(on, 2)
  mock.store(on)
  const run = (args: string) =>
    $.command.run({
      command: 'spellcheck',
      args,
      origin: { kind: 'composer' },
      presentation: { isFullscreen: false, columns: 120 },
    })

  expect((await run('add guitar = Jira')).text).toBe('Added: guitar → Jira.')
  expect(file.text).toContain('- Jira: giro, local jail, guitar\n')
  expect((await run('remove guitar')).text).toBe('Removed: guitar → Jira.')
  expect(file.text).toBe(GLOSSARY)
})
