import { compile } from 'css-select'
import { DomHandler, isTag, Text, type AnyNode, type ChildNode, type Element } from 'domhandler'
import {
  findAll,
  getAttributeValue,
  nextElementSibling,
  removeElement,
  removeSubsets,
  replaceElement,
  textContent,
  uniqueSort,
} from 'domutils'
import { Parser } from 'htmlparser2'

export class HtmlLimitError extends Error {}

// Bound the tree while it is being built. A byte limit alone still allows many
// tiny tags. Reject the whole page so a partial list cannot look complete.
class PageHandler extends DomHandler {
  private count = 0

  protected override addNode(node: ChildNode) {
    const parent = this.tagStack[this.tagStack.length - 1]
    if (++this.count > 300_000 || this.tagStack.length > 256 || parent.children.length >= 20_000)
      throw new HtmlLimitError('HTML structure exceeds limits')
    super.addNode(node)
  }
}

// Only the operations used by the source parsers. Selectors come from code,
// never from a page. Replacements are literal text, never parsed as markup.
class Selection {
  private readonly nodes: Element[]

  constructor(nodes: Element[]) {
    this.nodes = nodes
  }

  get length() {
    return this.nodes.length
  }

  toArray() {
    return this.nodes.slice()
  }

  each(fn: (index: number, node: Element) => void) {
    this.nodes.forEach((node, i) => fn(i, node))
  }

  filter(fn: (index: number, node: Element) => boolean) {
    return new Selection(this.nodes.filter((node, i) => fn(i, node)))
  }

  eq(index: number) {
    const node = this.nodes.at(index)
    return new Selection(node ? [node] : [])
  }

  first() {
    return this.eq(0)
  }

  last() {
    return this.eq(-1)
  }

  text() {
    return textContent(this.nodes)
  }

  attr(name: string) {
    const node = this.nodes[0]
    if (!node) return undefined
    // The page-size selector may use the option label as its value.
    const value = getAttributeValue(node, name)
    return value === undefined && node.name === 'option' && name === 'value' ? textContent(node) : value
  }

  is(selector: string) {
    return this.nodes.some(compile<AnyNode, Element>(selector))
  }

  find(selector: string) {
    // Search descendants only, visiting overlapping subtrees just once.
    const children = this.nodes.flatMap((node) => node.children.filter(isTag))
    const matches = compile<AnyNode, Element>(selector, { context: this.nodes })
    return new Selection(findAll(matches, removeSubsets(children)))
  }

  children(selector: string) {
    const matches = compile<AnyNode, Element>(selector)
    return new Selection(this.nodes.flatMap((node) => node.children.filter(isTag).filter(matches)))
  }

  next(selector: string) {
    const matches = compile<AnyNode, Element>(selector)
    const siblings: Element[] = []
    for (const node of this.nodes) {
      const next = nextElementSibling(node)
      if (next && matches(next)) siblings.push(next)
    }
    return new Selection(siblings)
  }

  closest(selector: string) {
    const matches = compile<AnyNode, Element>(selector)
    const found = new Set<Element>()
    for (const node of this.nodes) {
      for (let p: AnyNode | null = node; p && isTag(p); p = p.parent) {
        if (matches(p)) {
          found.add(p)
          break
        }
      }
    }
    return new Selection([...found])
  }

  add(other: Selection) {
    return new Selection(uniqueSort([...this.nodes, ...other.nodes]))
  }

  clone() {
    return new Selection(this.nodes.map((node) => node.cloneNode(true)))
  }

  remove() {
    this.nodes.forEach(removeElement)
    return this
  }

  replaceWith(text: string) {
    for (const node of this.nodes) replaceElement(node, new Text(text))
  }
}

export function load(html: string) {
  const handler = new PageHandler()
  new Parser(handler).end(html)
  function query(selector: string | Element) {
    if (typeof selector !== 'string') return new Selection([selector])
    // Use the same tree walk for pages and subtrees, including template contents.
    return new Selection(findAll(compile<AnyNode, Element>(selector), handler.root))
  }
  query.text = () => textContent(handler.root)
  return query
}
