import { readFile } from 'node:fs/promises'
import path from 'node:path'

// Minimal replacement for the unmaintained `postcss-inline-svg` plugin,
// covering exactly the subset used by style.css: svg-load()/svg-inline()
// in declarations, @svg-load at-rules with root params and
// [attr="value"] selectors. Output is byte-compatible with the original
// plugin for this project's icons (verified against a build baseline).

const encode = (code) =>
  code
    .replace(/%/g, '%25')
    .replace(/</g, '%3C')
    .replace(/>/g, '%3E')
    .replace(/&/g, '%26')
    .replace(/#/g, '%23')
    .replace(/{/g, '%7B')
    .replace(/}/g, '%7D')

const addXmlns = (code) =>
  code.includes('xmlns')
    ? code
    : code.replace(/<svg/, '<svg xmlns="http://www.w3.org/2000/svg"')

const toDataUri = (code) =>
  `"data:image/svg+xml;charset=utf-8,${code
    .replace(/'/g, '%22')
    .replace(/"/g, "'")
    .replace(/\s+/g, ' ')
    .trim()}"`

const escapeRe = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const escapeAttr = (value) => value.replace(/"/g, '&quot;')

// Set `prop="value"` on an opening tag, replacing an existing attribute.
function setAttrOnTag(tag, prop, value) {
  const attr = new RegExp(`(\\s${prop}\\s*=\\s*)(?:"[^"]*"|'[^']*')`)
  if (attr.test(tag)) return tag.replace(attr, `$1"${escapeAttr(value)}"`)
  const end = tag.lastIndexOf('>')
  return `${tag.slice(0, end)} ${prop}="${escapeAttr(value)}"${tag.slice(end)}`
}

// Apply [attr="value"] selector params to descendants only (css-select
// selectAll does not match the root element itself).
function applySelectors(code, selectors) {
  const root = code.match(/<svg\b[^>]*>/)
  if (!root) return code
  const head = code.slice(0, root.index + root[0].length)
  const rest = code.slice(root.index + root[0].length)
  return (
    head +
    Object.entries(selectors).reduce((text, [selector, decls]) => {
      const parsed = selector.match(/^\[([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')\]$/)
      if (!parsed) return text
      const [, attr, value] = parsed
      const match = new RegExp(
        `(\\s${attr}\\s*=\\s*)(?:"${escapeRe(value)}"|'${escapeRe(value)}')`,
      )
      return Object.entries(decls).reduce((current, [prop, next]) => {
        const escaped = escapeAttr(next)
        if (prop === attr) {
          return current.replace(new RegExp(match.source, 'g'), `$1"${escaped}"`)
        }
        return current.replace(/<[A-Za-z][\w:-]*\b[^<>]*>/g, (tag) => {
          if (!match.test(tag)) return tag
          const end = tag.lastIndexOf('>')
          return `${tag.slice(0, end)} ${prop}="${escaped}"${tag.slice(end)}`
        })
      }, text)
    }, rest)
  )
}

function renderSvg(raw, params, selectors) {
  let code = raw
  const root = code.match(/<svg\b[^>]*>/)
  if (root) {
    let tag = root[0]
    for (const [prop, value] of Object.entries(params)) {
      tag = setAttrOnTag(tag, prop, value)
    }
    code = code.slice(0, root.index) + tag + code.slice(root.index + root[0].length)
  }
  code = applySelectors(code, selectors)
  // dom-serializer drops the space before self-closing "/>".
  code = code.replace(/ +\/>/g, '/>')
  code = addXmlns(code)
  code = encode(code)
  return `url(${toDataUri(code)})`
}

const parseParams = (args) => {
  const params = {}
  for (const part of args.split(',').slice(1)) {
    const parsed = part
      .trim()
      .match(/^([\w-]+)\s*[=:]\s*(?:"([^"]*)"|'([^']*)'|([^\s]+))$/)
    if (parsed) params[parsed[1]] = parsed[2] ?? parsed[3] ?? parsed[4]
  }
  return params
}

const parseAtRule = (params) => {
  const parsed = params.match(/^([\w-]+)\s+url\(\s*"([^"]+)"\s*\)$/)
  return parsed ? { name: parsed[1], url: parsed[2] } : null
}

export default function inlineSvg() {
  return {
    postcssPlugin: 'inline-svg',

    prepare(result) {
      const defs = new Map()
      const jobs = []

      return {
        AtRule: {
          'svg-load'(node) {
            const parsed = parseAtRule(node.params)
            if (!parsed) {
              node.warn(result, `Invalid "@svg-load" definition: ${node.params}`)
              return
            }
            const params = {}
            const selectors = {}
            node.each((child) => {
              if (child.type === 'decl') {
                params[child.prop] = child.value
              } else if (child.type === 'rule') {
                const decls = {}
                child.each((grandchild) => {
                  if (grandchild.type === 'decl') {
                    decls[grandchild.prop] = grandchild.value
                  }
                })
                selectors[child.selectors] = { ...selectors[child.selectors], ...decls }
              }
            })
            defs.set(parsed.name, { url: parsed.url, params, selectors })
            node.remove()
          },
        },

        Declaration(node) {
          if (
            !node.value.includes('svg-load(') &&
            !node.value.includes('svg-inline(')
          ) {
            return
          }
          const file =
            (node.source && node.source.input && node.source.input.file) || process.cwd()
          const tasks = []
          const value = node.value.replace(
            /(svg-load|svg-inline)\(([^)]*)\)/g,
            (match, kind, args) => {
              const key = `__INLINE_SVG_${tasks.length}__`
              tasks.push({ kind, args: args.trim() })
              return key
            },
          )
          jobs.push({ node, file, value, tasks })
        },

        async OnceExit() {
          await Promise.all(
            jobs.map(async ({ node, file, value, tasks }) => {
              let output = value
              for (let i = 0; i < tasks.length; i += 1) {
                const { kind, args } = tasks[i]
                const placeholder = `__INLINE_SVG_${i}__`
                try {
                  let spec
                  if (kind === 'svg-load') {
                    const url = args.split(',')[0].trim().replace(/^["']|["']$/g, '')
                    spec = { url, params: parseParams(args), selectors: {} }
                  } else {
                    spec = defs.get(args)
                    if (!spec) throw new Error(`Unknown "@svg-load" definition "${args}"`)
                  }
                  const raw = await readFile(path.resolve(path.dirname(file), spec.url), 'utf8')
                  output = output.replace(placeholder, renderSvg(raw, spec.params, spec.selectors))
                } catch (error) {
                  node.warn(result, error.message)
                  output = output.replace(placeholder, `${kind}(${args})`)
                }
              }
              node.value = output
            }),
          )
        },
      }
    },
  }
}
