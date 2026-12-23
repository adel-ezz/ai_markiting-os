import { createApp } from './bootstrap.js';
import { ENV, type Env } from './config/env.js';

async function main(): Promise<void> {
  const app = await createApp();
  const env = app.get<Env>(ENV);
  await app.listen(env.API_PORT, env.API_HOST);
  process.stdout.write(`AMOS API listening on http://${env.API_HOST}:${env.API_PORT}/api/v1\n`);
}

main().catch((err: unknown) => {
  process.stderr.write(
    `Fatal startup error: ${err instanceof Error ? err.message : String(err)}\n`,
  );
  process.exit(1);
});
