import {defineConfig} from '@mizchi/mutator';

export default defineConfig({
  include: ['src/session-clock.mts', 'src/semantic.mts'],
  runner: 'vitest',
  vitestConfig: 'vitest.config.mjs',
  reporters: ['text', 'json'],
  fullDryRun: true,
  timeBudget: 600,
});
