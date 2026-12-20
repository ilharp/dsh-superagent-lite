import Schema from '@deepseek-ai/schemastery'

/** Deployment settings of the Superagent Lite orchestrator. */
export interface Config {
  /** Agent preset every Worker Session runs; defaults to `standard`. */
  workerAgentPreset: string
  /** Plugin-wide limit of simultaneously running Worker turns; defaults to 3. */
  maxWorkers: number
}

/** Loader schema for the plugin configuration. */
export const Config: Schema<Config> = Schema.object({
  workerAgentPreset: Schema.string()
    .default('standard')
    .description('Agent preset used to create Worker Sessions.'),
  maxWorkers: Schema.natural()
    .min(1)
    .default(3)
    .description(
      'Maximum number of simultaneously running Workspace Workers across all Routers.',
    ),
})
