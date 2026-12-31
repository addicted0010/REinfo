import assert from 'node:assert/strict'
import test from 'node:test'
import { HtmlLimitError, load } from '../src/html.ts'

test('overlapping card queries visit each descendant once and keep the original selection intact', () => {
  const $ = load(`
    <section><span>A</span><section><span>B</span></section></section>
    <span>unrelated</span><section><span>C</span></section>`)
  const cards = $('section')
  assert.equal(cards.find('span').text(), 'ABC')
  assert.equal(cards.find('section').length, 1)
  assert.equal(cards.length, 3)
  assert.equal(cards.eq(1).text(), 'B')
})

test('page size, decoded links and literal separators survive extraction without executing markup', () => {
  const $ = load(`
    <select><option selected>20</option><option value="">all</option></select>
    <a href="/?a=1&amp;b=2">東<br>西</a><template><i>sample</i></template>`)
  assert.equal($('option[selected]').attr('value'), '20')
  assert.equal($('option').last().attr('value'), '')
  assert.equal($('a').attr('href'), '/?a=1&b=2')
  $('br').replaceWith('<br>')
  assert.equal($('a').text(), '東<br>西')
  assert.equal($('br').length, 0)
  assert.equal($('template').find('i').text(), 'sample')
})

test('tree limits reject an entire page and do not affect the next parse', () => {
  const rows = '<tr><td>1</td></tr>'.repeat(2_000)
  assert.throws(() => load('<div>'.repeat(257)), HtmlLimitError)
  assert.throws(() => load('<main>' + '<br>'.repeat(20_001)), HtmlLimitError)
  assert.throws(() => load(('<table>' + rows + '</table>').repeat(50)), HtmlLimitError)
  assert.equal(load('<table>' + rows + '</table>')('tr').length, 2_000)
})
