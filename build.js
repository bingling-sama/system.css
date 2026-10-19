#!/usr/bin/env node
import dedent from 'dedent'
import ejs from 'ejs'
import { cp, mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import hljs from 'highlight.js/lib/core'
import xml from 'highlight.js/lib/languages/xml'
import { transform } from 'lightningcss'
import postcss from 'postcss'
import inlineSvg from 'postcss-inline-svg'

const root = fileURLToPath(new URL('.', import.meta.url))
const { homepage, version } = JSON.parse(
  await readFile(path.join(root, 'package.json'), 'utf8'),
)
hljs.registerLanguage('xml', xml)

async function buildCSS() {
  const input =
    `/*! system.css v${version} - ${homepage} */\n` +
    (await readFile(path.join(root, 'style.css'), 'utf8'))

  const inlined = await postcss([inlineSvg()]).process(input, {
    from: path.join(root, 'style.css'),
    map: false,
  })
  if (
    inlined.css.includes('svg-load(') ||
    inlined.css.includes('svg-inline(')
  ) {
    throw new Error('Unresolved SVG reference in system.css; check icon paths.')
  }
  const result = transform({
    filename: 'system.css',
    code: Buffer.from(inlined.css),
    minify: true,
    sourceMap: true,
    targets: { safari: (16 << 16) | (4 << 8) },
  })
  await mkdir(path.join(root, 'dist'), { recursive: true })
  await Promise.all([
    writeFile(
      path.join(root, 'dist/system.css'),
      Buffer.concat([
        result.code,
        Buffer.from('\n/*# sourceMappingURL=system.css.map */\n'),
      ]),
    ),
    writeFile(path.join(root, 'dist/system.css.map'), result.map),
    cp(path.join(root, 'fonts'), path.join(root, 'dist/fonts'), {
      recursive: true,
    }),
    cp(path.join(root, 'icon'), path.join(root, 'dist/icon'), {
      recursive: true,
    }),
  ])
}

async function buildDocs() {
  let id = 0
  function getNewId() {
    return ++id
  }
  function getCurrentId() {
    return id
  }

  const template = await readFile(
    path.join(root, 'docs/index.html.ejs'),
    'utf8',
  )
  function example(code) {
    const magicBrackets = /\[\[(.*)\]\]/g
    const dedented = dedent(code)
    const inline = dedented.replace(magicBrackets, '$1')
    const escaped = hljs.highlight(dedented.replace(magicBrackets, ''), {
      language: 'xml',
    }).value

    return `<div class="example">
      ${inline}
      <details>
        <summary>Show code</summary>
        <pre><code>${escaped}</code></pre>
      </details>
    </div>`
  }

  const files = await readdir(path.join(root, 'docs'))
  await Promise.all(
    files
      .filter((file) => !file.endsWith('.ejs'))
      .map((file) =>
        cp(path.join(root, 'docs', file), path.join(root, 'dist', file), {
          recursive: true,
        }),
      ),
  )
  await writeFile(
    path.join(root, 'dist/index.html'),
    ejs.render(template, { getNewId, getCurrentId, example }),
  )
}

export default async function build() {
  await buildCSS()
  await buildDocs()
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  await build()
}
