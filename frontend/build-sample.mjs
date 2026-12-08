// 受控样本构建：把预览内核与样本入口打包到 frontend/sample/preview-lab.js
import { build } from 'esbuild'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { copyFileSync, mkdirSync, readdirSync, existsSync } from 'node:fs'

const here = dirname(fileURLToPath(import.meta.url))

// 受控样本入口打包到 frontend/sample，再由 Vite 的 publicDir 原样复制进构建产物
await build({
  entryPoints: [join(here, 'src/preview-lab.ts')],
  outfile: join(here, 'sample/preview-lab.js'),
  bundle: true,
  format: 'esm',
  target: ['es2022', 'chrome110'],
  minify: false,
  sourcemap: false,
  logLevel: 'info',
})

// 把样本静态资源同步到 sample-public，保证 dist 与源码一致
const src = join(here, 'sample')
const dst = join(here, 'sample-public', 'sample')
mkdirSync(dst, { recursive: true })
for (const name of readdirSync(src)) {
  if (!existsSync(join(src, name))) continue
  copyFileSync(join(src, name), join(dst, name))
}
console.log('sample-public 已同步')

