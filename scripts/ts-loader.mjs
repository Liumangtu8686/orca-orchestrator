import { existsSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { dirname, resolve } from 'node:path'

registerHooks({
  resolve(specifier, context, nextResolve) {
    if ((specifier.startsWith('./') || specifier.startsWith('../')) && !/\.[a-z0-9]+$/i.test(specifier)) {
      const parentDir = context.parentURL ? dirname(fileURLToPath(context.parentURL)) : process.cwd()
      const tsPath = resolve(parentDir, `${specifier}.ts`)
      if (existsSync(tsPath)) {
        return { url: pathToFileURL(tsPath).href, shortCircuit: true }
      }
      const indexTs = resolve(parentDir, specifier, 'index.ts')
      if (existsSync(indexTs)) {
        return { url: pathToFileURL(indexTs).href, shortCircuit: true }
      }
    }
    return nextResolve(specifier, context)
  }
})
