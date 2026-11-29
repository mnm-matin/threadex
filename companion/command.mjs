// Loads the `threadex` command from the plugin's TypeScript source. Node strips the types; this hook resolves
// the extensionless relative imports the source uses, as Orca's plugin loader does.
import { registerHooks } from 'node:module'

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context)
    } catch (error) {
      if (!/^\.\.?\//.test(specifier) || /\.[cm]?[jt]s$/.test(specifier)) throw error
      return nextResolve(specifier + '.ts', context)
    }
  }
})
await import('../src/command.ts')
